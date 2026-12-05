// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A render error in one panel stays in that panel (#1750): the layout draws each block inside its own boundary, whose
// fallback fills the panel's place with the error, so the rest of the view keeps working.

import { ErrorBoundary } from "@/element/errorboundary";
import { uxCloseBlock } from "@/store/keymodel";
import { ReactNode } from "react";
import { useT } from "./i18n/i18n";
import { MoltenButton } from "./suite/button";

export function BlockErrorFallback({ blockId, error }: { blockId: string; error?: Error }) {
    const t = useT();
    return (
        <div
            className="flex h-full w-full flex-col gap-2 overflow-auto rounded-6 border border-line-strong bg-surface-1 p-4"
            data-blockid={blockId}
            data-testid="block-error"
        >
            <div className="text-13 font-semibold text-primary">{t("wave.block.errorTitle")}</div>
            <div className="text-12 text-secondary">{t("wave.block.errorBody")}</div>
            {error?.message ? (
                <pre className="font-mono text-11 whitespace-pre-wrap break-words text-danger">{error.message}</pre>
            ) : null}
            <div>
                <MoltenButton
                    variant="secondary"
                    type="button"
                    className="rounded-4"
                    onClick={() => uxCloseBlock(blockId)}
                >
                    {t("wave.block.errorClose")}
                </MoltenButton>
            </div>
        </div>
    );
}

export function BlockErrorBoundary({ blockId, children }: { blockId: string; children: ReactNode }) {
    return <ErrorBoundary fallback={<BlockErrorFallback blockId={blockId} />}>{children}</ErrorBoundary>;
}
