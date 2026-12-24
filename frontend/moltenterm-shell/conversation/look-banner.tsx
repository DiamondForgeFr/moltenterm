// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a terminal says when the conversation was asked for and cannot show (FR-CONV-001, AC-3, #3068): a slim line over
// the top of the terminal, which is in front, with the reason in words and the way out. It floats over the terminal, so
// that it never changes its size, which the shell would hear, and it covers the terminal's first lines until it is
// closed: closing it changes nothing else. Never an empty conversation, never one drawn on a guess.

import { X } from "lucide-react";
import { useT } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import "../suite/suite-surfaces.css";
import { LookReason } from "./look-model";
import "./look.css";

export function LookBanner({
    reason,
    onChoose,
    onRetry,
    onDismiss,
}: {
    reason: LookReason;
    onChoose: () => void;
    onRetry: () => void;
    onDismiss: () => void;
}) {
    const t = useT();
    return (
        <div className="mt-look-banner df-popover" data-testid="look-banner" role="status">
            <Callout tone="info" compact plain>
                <span data-testid="look-banner-text">
                    {t("conversation.look.fallback", { reason: serverText(reason.messagetext, reason.message) })}
                </span>
                {/* A click on a control of the line leaves the keyboard where it is: a developer typing in the terminal who closes the line keeps typing. */}
                <span className="mt-look-banner-actions" onMouseDown={(e) => e.preventDefault()}>
                    {reason.choose ? (
                        <MoltenButton
                            type="button"
                            variant="secondary"
                            size="sm"
                            onClick={onChoose}
                            data-testid="look-choose"
                        >
                            {t("conversation.look.choose")}
                        </MoltenButton>
                    ) : null}
                    {reason.retry ? (
                        <MoltenButton
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={onRetry}
                            data-testid="look-retry"
                        >
                            {t("conversation.look.retry")}
                        </MoltenButton>
                    ) : null}
                    <MoltenButton
                        type="button"
                        variant="icon"
                        size="sm"
                        aria-label={t("conversation.look.dismiss")}
                        data-tip={t("conversation.look.dismiss")}
                        onClick={onDismiss}
                        data-testid="look-dismiss"
                    >
                        <X size={12} aria-hidden />
                    </MoltenButton>
                </span>
            </Callout>
        </div>
    );
}
