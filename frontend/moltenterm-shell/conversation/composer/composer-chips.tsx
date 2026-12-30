// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The share of its context window the session uses, at the left of the message field's foot (FR-CONV-003, AC-10, #3070, #3159). It
// is drawn only when the agent gave it: no share is ever guessed. A click opens the companion, where what fills the context is
// shown; it types nothing. The model and its effort are in the panel's bar (header/agent-bar.tsx).

import { useT } from "../../i18n/i18n";
import { MoltenButton } from "../../suite/button";

// From this share on the gauge warns, then alarms: the agent compacts or forgets what it was told.
export const ContextWarnPercent = 75;
export const ContextDangerPercent = 90;

export function contextTone(percent: number): "neutral" | "warning" | "danger" {
    if (percent >= ContextDangerPercent) {
        return "danger";
    }
    return percent >= ContextWarnPercent ? "warning" : "neutral";
}

// A ring that fills with the share, its word and its figure: bare text with its ring, no frame (the tone is the colour of both).
export function ContextButton({ percent, onClick }: { percent: number; onClick: () => void }) {
    const t = useT();
    if (percent == null || !(percent >= 0 && percent <= 100)) {
        return null;
    }
    return (
        <MoltenButton
            type="button"
            variant="ghost"
            size="sm"
            className="mt-composer-context"
            data-tone={contextTone(percent)}
            aria-label={t("conversation.composer.contextLabel", { percent })}
            data-tip={t("conversation.composer.contextOpen")}
            onClick={onClick}
            data-testid="composer-context"
            data-percent={percent}
        >
            <svg className="mt-composer-ring" viewBox="0 0 24 24" aria-hidden>
                <circle className="mt-composer-ring-track" cx="12" cy="12" r="9" pathLength="100" />
                <circle
                    className="mt-composer-ring-fill"
                    cx="12"
                    cy="12"
                    r="9"
                    pathLength="100"
                    strokeDasharray={`${percent} 100`}
                />
            </svg>
            <span>
                <span className="mt-composer-context-word">{t("conversation.composer.contextWord")} </span>
                {t("conversation.composer.contextFigure", { percent })}
            </span>
        </MoltenButton>
    );
}
