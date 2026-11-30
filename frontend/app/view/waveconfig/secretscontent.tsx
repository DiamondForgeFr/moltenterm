// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { SecretNameRegex, type WaveConfigViewModel } from "@/app/view/waveconfig/waveconfig-model";
import { cn } from "@/util/util";
import { useAtomValue, useSetAtom } from "jotai";
import { memo, useEffect, useMemo } from "react";
import { MoltenWave } from "../../../moltenterm-shell/molten-button"; // MOLTENTERM-PATCH (#145)
import { DominoLoader } from "../../../moltenterm-shell/suite/suite"; // MOLTENTERM-PATCH (#1714)

interface ErrorDisplayProps {
    message: string;
    variant?: "error" | "warning";
}

const ErrorDisplay = memo(({ message, variant = "error" }: ErrorDisplayProps) => {
    const icon = variant === "error" ? "fa-circle-exclamation" : "fa-triangle-exclamation";
    const baseClasses = "flex items-center gap-2 p-4 border rounded-lg";
    // MOLTENTERM-PATCH (#2647): this view's colours are the app's tokens (danger and warning of the heat scale, panel and
    // line, the veil and the sink), not Tailwind's zinc, red and yellow, so it follows the light theme.
    const variantClasses =
        variant === "error"
            ? "bg-error/10 border-error/20 text-danger"
            : "bg-warning/10 border-warning/20 text-warning";

    return (
        <div className={`${baseClasses} ${variantClasses}`}>
            <i className={`fa-sharp fa-solid ${icon}`} />
            <span>{message}</span>
        </div>
    );
});
ErrorDisplay.displayName = "ErrorDisplay";

const LoadingSpinner = memo(({ message }: { message: string }) => {
    return (
        <div className="flex flex-col items-center justify-center gap-3 py-12">
            {/* MOLTENTERM-PATCH (#1714): waiting = domino (DS-SHELL-154) */}
            <DominoLoader size="card" />
            <span className="text-muted">{message}</span>
        </div>
    );
});
LoadingSpinner.displayName = "LoadingSpinner";

const EmptyState = memo(({ onAddSecret }: { onAddSecret: () => void }) => {
    return (
        <div className="flex flex-col items-center justify-center gap-4 py-12 h-full bg-panel rounded-lg">
            <i className="fa-sharp fa-solid fa-key text-4xl text-muted" />
            <h3 className="text-lg font-semibold text-secondary">No Secrets</h3>
            <p className="text-muted">Add a secret to get started</p>
            <button
                className="molten-btn flex items-center gap-2 px-4 py-2 rounded cursor-pointer"
                onClick={onAddSecret}
            >
                <i className="fa-sharp fa-solid fa-plus" />
                <span className="font-medium">Add New Secret</span>
                <MoltenWave />
            </button>
        </div>
    );
});
EmptyState.displayName = "EmptyState";

const CLIInfoBubble = memo(() => {
    return (
        <div className="flex flex-col gap-2 p-4 m-4 bg-panel rounded-lg">
            <div className="flex items-center gap-2">
                <i className="fa-sharp fa-solid fa-terminal text-muted" />
                <div className="text-sm font-medium text-secondary">CLI Access</div>
            </div>
            <div className="font-mono text-xs bg-sink/20 px-3 py-2 rounded leading-relaxed text-secondary">
                wsh secret list
                <br />
                wsh secret get [name]
                <br />
                wsh secret set [name]=[value]
            </div>
        </div>
    );
});
CLIInfoBubble.displayName = "CLIInfoBubble";

interface SecretListViewProps {
    secretNames: string[];
    onSelectSecret: (name: string) => void;
    onAddSecret: () => void;
}

const SecretListView = memo(({ secretNames, onSelectSecret, onAddSecret }: SecretListViewProps) => {
    return (
        <div className="flex flex-col h-full w-full rounded-lg">
            <div className="flex flex-col divide-y divide-line-strong">
                {secretNames.map((name) => (
                    <div
                        key={name}
                        className={cn("flex items-center gap-3 p-4 hover:bg-hover cursor-pointer transition-colors")}
                        onClick={() => onSelectSecret(name)}
                    >
                        <i className="fa-sharp fa-solid fa-key text-accent-500" />
                        <span className="flex-1 font-mono">{name}</span>
                        <i className="fa-sharp fa-solid fa-chevron-right text-muted text-sm" />
                    </div>
                ))}
                <div
                    className={cn(
                        "flex items-center justify-center gap-2 p-4 hover:bg-hover cursor-pointer transition-colors border-t-2 border-line-control"
                    )}
                    onClick={onAddSecret}
                >
                    <i className="fa-sharp fa-solid fa-plus text-accent-500" />
                    <span className="font-medium text-accent-500">Add New Secret</span>
                </div>
            </div>
            <CLIInfoBubble />
        </div>
    );
});
SecretListView.displayName = "SecretListView";

interface AddSecretFormProps {
    newSecretName: string;
    newSecretValue: string;
    isLoading: boolean;
    canAdd: boolean;
    onNameChange: (name: string) => void;
    onValueChange: (value: string) => void;
    onCancel: () => void;
    onSubmit: () => void;
}

const AddSecretForm = memo(
    ({
        newSecretName,
        newSecretValue,
        isLoading,
        canAdd,
        onNameChange,
        onValueChange,
        onCancel,
        onSubmit,
    }: AddSecretFormProps) => {
        const isNameInvalid = newSecretName !== "" && !SecretNameRegex.test(newSecretName);

        return (
            <div
                className="flex flex-col gap-4 min-h-full p-6 bg-panel rounded-lg"
                onKeyDown={(event) => {
                    if (event.key === "Escape") onCancel();
                }}
            >
                <h3 className="text-lg font-semibold">Add New Secret</h3>
                <div className="flex flex-col gap-2">
                    <label className="text-sm font-medium">Secret Name</label>
                    <input
                        type="text"
                        className={cn(
                            "px-3 py-2 bg-sink/25 border rounded focus:outline-none",
                            isNameInvalid
                                ? "border-error focus:border-error"
                                : "border-line-control focus:border-accent-500"
                        )}
                        value={newSecretName}
                        onChange={(e) => onNameChange(e.target.value)}
                        placeholder="MY_SECRET_NAME"
                        disabled={isLoading}
                    />
                    <div className="text-xs text-muted">
                        Must start with a letter and contain only letters, numbers, and underscores
                    </div>
                </div>
                <div className="flex flex-col gap-2">
                    <label className="text-sm font-medium">Secret Value</label>
                    <textarea
                        className="px-3 py-2 bg-sink/25 border border-line-control rounded focus:outline-none focus:border-accent-500 font-mono text-sm"
                        value={newSecretValue}
                        onChange={(e) => onValueChange(e.target.value)}
                        placeholder="Enter secret value..."
                        disabled={isLoading}
                        rows={4}
                    />
                </div>
                <div className="flex gap-2 justify-end">
                    <button
                        className="px-4 py-2 bg-hover hover:bg-hoverbg rounded cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        onClick={onCancel}
                    >
                        Cancel
                    </button>
                    <button
                        className="molten-btn px-4 py-2 rounded cursor-pointer disabled:opacity-50 flex items-center gap-2"
                        onClick={onSubmit}
                        disabled={!canAdd || isNameInvalid || newSecretName.trim() === ""}
                    >
                        {isLoading ? (
                            <>
                                <DominoLoader />
                                Adding...
                            </>
                        ) : (
                            "Add Secret"
                        )}
                        <MoltenWave />
                    </button>
                </div>
            </div>
        );
    }
);
AddSecretForm.displayName = "AddSecretForm";

interface SecretDetailViewProps {
    model: WaveConfigViewModel;
}

const SecretDetailView = memo(({ model }: SecretDetailViewProps) => {
    const secretName = useAtomValue(model.selectedSecretAtom);
    const secretValue = useAtomValue(model.secretValueAtom);
    const secretShown = useAtomValue(model.secretShownAtom);
    // MOLTENTERM-PATCH (#813): the model distinguishes unloaded values from deliberate edits.
    const isLoading = useAtomValue(model.secretOperationBusyAtom);
    const canSave = useAtomValue(model.secretCanSaveAtom);
    const edited = useAtomValue(model.secretEditedAtom);

    if (!secretName) {
        return null;
    }

    return (
        <div
            className="flex flex-col gap-4 min-h-full p-6 bg-panel rounded-lg"
            onKeyDown={(event) => {
                if (event.key === "Escape") model.closeSecretView();
            }}
        >
            <div className="flex items-center gap-2">
                <i className="fa-sharp fa-solid fa-key text-accent-500" />
                <h3 className="text-lg font-semibold">{secretName}</h3>
            </div>
            <div className="flex flex-col gap-2">
                <label className="text-sm font-medium">Secret Value</label>
                <textarea
                    ref={(ref) => {
                        model.secretValueRef = ref;
                        if (ref) {
                            ref.focus();
                        }
                    }}
                    className="px-3 py-2 bg-sink/25 border border-line-control rounded focus:outline-none focus:border-accent-500 font-mono text-sm"
                    value={secretValue}
                    onChange={(e) => model.editSecretValue(e.target.value)}
                    disabled={isLoading}
                    rows={6}
                    placeholder={!secretShown ? "Enter new secret value..." : ""}
                />
                {!secretShown && (
                    <div className="text-sm text-muted">
                        The current secret value is not shown by default for security purposes.{" "}
                        {isLoading ? (
                            <span className="text-muted">
                                <DominoLoader /> Loading...
                            </span>
                        ) : (
                            <button
                                className="text-accent-500 underline hover:text-accent-400 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                                onClick={() => model.showSecret()}
                                disabled={isLoading || edited}
                            >
                                Show Secret
                            </button>
                        )}
                    </div>
                )}
            </div>
            <div className="flex gap-2 justify-between">
                <button
                    className="molten-btn molten-btn-destructive px-4 py-2 rounded cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
                    onClick={() => model.deleteSecret()}
                    disabled={isLoading}
                    data-tip="Delete this secret" // MOLTENTERM-PATCH (#2661): the suite's tip, not a native title
                >
                    {isLoading ? (
                        <>
                            <DominoLoader />
                            Deleting...
                        </>
                    ) : (
                        <>
                            <i className="fa-sharp fa-solid fa-trash" />
                            Delete
                        </>
                    )}
                    <MoltenWave />
                </button>
                <div className="flex gap-2">
                    <button
                        className="px-4 py-2 bg-hover hover:bg-hoverbg rounded cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                        onClick={() => model.closeSecretView()}
                    >
                        Cancel
                    </button>
                    <button
                        className="molten-btn px-4 py-2 rounded cursor-pointer disabled:opacity-50 flex items-center gap-2"
                        onClick={() => model.saveSecret()}
                        disabled={!canSave}
                    >
                        {isLoading ? (
                            <>
                                <DominoLoader />
                                Saving...
                            </>
                        ) : (
                            "Save"
                        )}
                        <MoltenWave />
                    </button>
                </div>
            </div>
        </div>
    );
});
SecretDetailView.displayName = "SecretDetailView";

interface SecretsContentProps {
    model: WaveConfigViewModel;
}

export const SecretsContent = memo(({ model }: SecretsContentProps) => {
    const secretNames = useAtomValue(model.secretNamesAtom);
    const selectedSecret = useAtomValue(model.selectedSecretAtom);
    const isLoading = useAtomValue(model.secretOperationBusyAtom);
    const listLoading = useAtomValue(model.secretsLoadingAtom);
    const canAdd = useAtomValue(model.secretCanAddAtom);
    const errorMessage = useAtomValue(model.secretErrorAtom);
    const storageBackendError = useAtomValue(model.storageBackendErrorAtom);
    const isAddingNew = useAtomValue(model.isAddingNewAtom);
    const newSecretName = useAtomValue(model.newSecretNameAtom);
    const newSecretValue = useAtomValue(model.newSecretValueAtom);

    const setNewSecretName = useSetAtom(model.newSecretNameAtom);
    const setNewSecretValue = useSetAtom(model.newSecretValueAtom);

    useEffect(() => () => model.closeSecretView(), [model]);

    const sortedSecretNames = useMemo(() => {
        return [...secretNames].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    }, [secretNames]);

    if (storageBackendError) {
        return (
            <div className="w-full h-full">
                <div className="p-4">
                    <ErrorDisplay message={storageBackendError} variant="warning" />
                </div>
            </div>
        );
    }

    if (listLoading && secretNames.length === 0 && !selectedSecret && !isAddingNew) {
        return (
            <div className="w-full h-full">
                <div>
                    <LoadingSpinner message="Loading secrets..." />
                </div>
            </div>
        );
    }

    const renderContent = () => {
        if (isAddingNew) {
            return (
                <AddSecretForm
                    newSecretName={newSecretName}
                    newSecretValue={newSecretValue}
                    isLoading={isLoading}
                    canAdd={canAdd}
                    onNameChange={setNewSecretName}
                    onValueChange={setNewSecretValue}
                    onCancel={() => model.cancelAddingSecret()}
                    onSubmit={() => model.addNewSecret()}
                />
            );
        }

        if (selectedSecret) {
            return <SecretDetailView model={model} />;
        }

        if (secretNames.length === 0) {
            return <EmptyState onAddSecret={() => model.startAddingSecret()} />;
        }

        return (
            <SecretListView
                secretNames={sortedSecretNames}
                onSelectSecret={(name) => model.viewSecret(name)}
                onAddSecret={() => model.startAddingSecret()}
            />
        );
    };

    return (
        <div className="w-full h-full">
            {errorMessage && (
                <div className="p-4">
                    <ErrorDisplay message={errorMessage} />
                </div>
            )}
            {renderContent()}
        </div>
    );
});

SecretsContent.displayName = "SecretsContent";
