// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The question a rerun asks in a CI/CD row (FR-SHELL-057, DS-SHELL-099): inside the row, with Cancel and the confirming button.
// The row's actions themselves (Log, Rerun, GitHub) are buttons of the compact run row, always in view (#2699): the hover
// reveal this file used to draw for them went with the CI local and CI remote tabs.

import { useEffect, useRef } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { InlineConfirm } from "../suite/inline-confirm";
import { DominoLoader } from "../suite/suite";

// The question a rerun asks, in the row: Escape or Cancel leaves it, and the focus goes back to the Rerun button.
export function RerunConfirm({
    question,
    confirmLabel,
    busy,
    error,
    onConfirm,
    onCancel,
}: {
    question: string;
    confirmLabel: string;
    busy: boolean;
    error: string;
    onConfirm: () => void;
    onCancel: () => void;
}) {
    const t = useT();
    const cancelRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        cancelRef.current?.focus();
    }, []);
    return (
        <InlineConfirm
            tone="warning"
            layout="row"
            label={question}
            className="mx-3 mb-2"
            onEscape={busy ? undefined : onCancel}
            data-testid="ci-rerun-confirm"
            actions={
                <>
                    <MoltenButton
                        ref={cancelRef}
                        variant="secondary"
                        type="button"
                        className="h-6 px-2 py-0"
                        onClick={onCancel}
                        disabled={busy}
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="inline-flex h-6 items-center px-2 py-0 font-medium"
                        onClick={onConfirm}
                        disabled={busy}
                        aria-busy={busy}
                        data-testid="ci-rerun-confirm-go"
                    >
                        {busy ? <DominoLoader className="mr-1.5" /> : null}
                        {busy ? t("mc.common.starting") : confirmLabel}
                    </MoltenButton>
                </>
            }
            footer={
                error ? (
                    <span className="basis-full text-12 text-danger" role="alert">
                        {error}
                    </span>
                ) : null
            }
        >
            <span className="text-primary">{question}</span>
        </InlineConfirm>
    );
}
