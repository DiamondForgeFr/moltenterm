// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The question a run of the developer's own asks when no heavy-work slot is free (#2768, FR-SHELL-161): the suite's inline
// confirm, in place, with the holders named and the two answers. Escape or Cancel leaves it and nothing started.

import { useEffect, useRef } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { InlineConfirm } from "../suite/inline-confirm";
import { DominoLoader } from "../suite/suite";
import { slotAskView, type SlotAnswer, type SlotBusy } from "./slot-ask-model";

export function SlotAsk({
    busy,
    starting,
    error,
    onAnswer,
    onCancel,
    className,
}: {
    busy: SlotBusy;
    // An answer was given and the run is starting.
    starting?: boolean;
    error?: string;
    onAnswer: (answer: SlotAnswer) => void;
    onCancel: () => void;
    className?: string;
}) {
    const t = useT();
    const view = slotAskView(busy);
    const cancelRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        cancelRef.current?.focus();
    }, []);
    return (
        <InlineConfirm
            tone="warning"
            layout="stack"
            label={view.question}
            className={className}
            onEscape={starting ? undefined : onCancel}
            data-testid="slot-ask"
            actions={
                <>
                    <MoltenButton
                        ref={cancelRef}
                        variant="secondary"
                        type="button"
                        className="h-6 px-2 py-0"
                        onClick={onCancel}
                        disabled={starting}
                        data-testid="slot-ask-cancel"
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    {view.choices.map((choice) => (
                        <MoltenButton
                            key={choice.answer}
                            variant="secondary"
                            type="button"
                            className="inline-flex h-6 items-center px-2 py-0 font-medium"
                            onClick={() => onAnswer(choice.answer)}
                            disabled={starting}
                            aria-busy={starting}
                            data-tip={choice.hint}
                            data-testid={`slot-ask-${choice.answer}`}
                        >
                            {starting ? <DominoLoader className="mr-1.5" /> : null}
                            {choice.label}
                        </MoltenButton>
                    ))}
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
            <span className="text-primary">{view.question}</span>
            {view.holders ? <span className="block text-12 text-secondary">{view.holders}</span> : null}
        </InlineConfirm>
    );
}
