// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { useLayoutEffect, useRef } from "react";
import { DialogFrame } from "./dialog-frame";
import { useT } from "./i18n/i18n";
import { MoltenButton } from "./suite/button";

export function TabCloseConfirmation({ onAnswer }: { onAnswer: (confirmed: boolean) => void }) {
    const t = useT();
    const cancelRef = useRef<HTMLButtonElement>(null);
    const answerRef = useRef(onAnswer);
    answerRef.current = onAnswer;
    useLayoutEffect(() => {
        cancelRef.current?.focus();
        const onKey = (event: KeyboardEvent) => {
            const ownDialog = cancelRef.current?.closest('[role="dialog"]');
            const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
            if (event.key !== "Escape" || ownDialog == null || dialogs[dialogs.length - 1] !== ownDialog) {
                return;
            }
            event.preventDefault();
            event.stopImmediatePropagation();
            answerRef.current(false);
        };
        document.addEventListener("keydown", onKey, true);
        return () => document.removeEventListener("keydown", onKey, true);
    }, []);
    const stop = (event: React.SyntheticEvent) => event.stopPropagation();
    return (
        // Portal events still bubble through React's tab row: cancellation must never select, rename or close it.
        <span
            className="contents"
            onClick={stop}
            onDoubleClick={stop}
            onMouseDown={stop}
            onMouseUp={stop}
            onPointerDown={stop}
            onPointerUp={stop}
            onAuxClick={stop}
            onContextMenu={stop}
            onKeyDown={stop}
            onKeyUp={stop}
        >
            <DialogFrame
                role="molten-semantic-tab-close"
                title={t("dialog.closeTab.button")}
                trapFocus
                onBackdrop={() => onAnswer(false)}
                buttons={
                    <>
                        <MoltenButton ref={cancelRef} variant="secondary" type="button" onClick={() => onAnswer(false)}>
                            {t("common.cancel")}
                        </MoltenButton>
                        <MoltenButton variant="destructive" type="button" onClick={() => onAnswer(true)}>
                            {t("dialog.closeTab.button")}
                        </MoltenButton>
                    </>
                }
            >
                <p>{t("dialog.closeTab.message")}</p>
            </DialogFrame>
        </span>
    );
}
