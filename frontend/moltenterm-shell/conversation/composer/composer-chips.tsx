// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The two facts the message field's foot tells about the session (FR-CONV-003, AC-10, #3070): the model the agent says it runs,
// and the share of its context window the session uses. Each one is drawn only when the agent gave it: no model name and no gauge
// is ever guessed. The model is a control that goes to the terminal, where the agent's own menu changes it; it types nothing.

import { ChevronDown } from "lucide-react";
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

export function ModelChip({ model, onClick }: { model: string; onClick: () => void }) {
    const t = useT();
    if (model === "") {
        return null;
    }
    return (
        <MoltenButton
            type="button"
            variant="ghost"
            size="sm"
            className="mt-composer-model"
            aria-label={t("conversation.composer.modelLabel", { model })}
            data-tip={t("conversation.composer.modelOpen", { model })}
            onClick={onClick}
            data-testid="composer-model"
        >
            <span className="mt-composer-model-name">{model}</span>
            <ChevronDown size={12} aria-hidden />
        </MoltenButton>
    );
}

// A ring that fills with the share, and its figure: bare text with its ring, no frame (the tone is the colour of both).
export function ContextChip({ percent }: { percent: number }) {
    const t = useT();
    if (percent == null || !(percent >= 0 && percent <= 100)) {
        return null;
    }
    const tone = contextTone(percent);
    return (
        <span
            className="mt-composer-context"
            data-tone={tone}
            role="img"
            aria-label={t("conversation.composer.contextLabel", { percent })}
            data-tip={t("conversation.composer.contextUsed", { percent })}
            data-testid="composer-context"
            data-percent={percent}
        >
            <svg className="mt-composer-ring" viewBox="0 0 16 16" aria-hidden>
                <circle className="mt-composer-ring-track" cx="8" cy="8" r="6" pathLength="100" />
                <circle
                    className="mt-composer-ring-fill"
                    cx="8"
                    cy="8"
                    r="6"
                    pathLength="100"
                    strokeDasharray={`${percent} 100`}
                />
            </svg>
            {t("conversation.composer.contextFigure", { percent })}
        </span>
    );
}
