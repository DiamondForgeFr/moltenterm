// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The question asked when a folder chosen for a workspace lies outside its context's folder (#2518, FR-SHELL-158): it
// never blocks, one answer keeps the folder and the panels of the workspace may then leave the context's. Escape keeps
// nothing and asks nothing more.

import { DialogFrame } from "./dialog-frame";
import { useT } from "./i18n/i18n";
import { MoltenButton } from "./suite/button";

export function FolderOutsideDialog({
    contextName,
    contextFolder,
    onUse,
    onChooseAnother,
    onCancel,
}: {
    contextName: string;
    contextFolder: string;
    onUse: () => void;
    onChooseAnother: () => void;
    onCancel: () => void;
}) {
    const t = useT();
    return (
        <DialogFrame
            role="workspace-folder-outside"
            title={t("workspace.project.outsideContextTitle", { name: contextName })}
            onEscape={onCancel}
            buttons={
                <>
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        data-testid="folder-outside-another"
                        onClick={onChooseAnother}
                        autoFocus
                    >
                        {t("workspace.project.chooseAnother")}
                    </MoltenButton>
                    <MoltenButton variant="primary" type="button" data-testid="folder-outside-use" onClick={onUse}>
                        {t("workspace.project.useFolder")}
                    </MoltenButton>
                </>
            }
        >
            <p className="text-secondary">{t("workspace.project.outsideContextBody")}</p>
            <p className="mt-1 break-all font-mono text-11 text-primary" data-tip={contextFolder}>
                {contextFolder}
            </p>
        </DialogFrame>
    );
}
