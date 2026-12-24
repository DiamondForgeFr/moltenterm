// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a conversation with no message offers (FR-CONV-002, #3069, AC-8): a few starting points. Choosing one puts its words
// in the message field and sends nothing, so the developer reads, changes and sends them. They show only where there is a
// field to write into (conversation-draft.ts): a control that does nothing is never drawn.

import { MessageSquare } from "lucide-react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";

export const StartKeys = ["explain", "plan", "review", "tests"] as const;

export function StartingPoints({ onPick }: { onPick: (text: string) => void }) {
    const t = useT();
    return (
        <div className="mt-conv-starts" data-testid="conversation-starts">
            <MessageSquare className="mt-conv-starts-icon" aria-hidden />
            <h2 className="mt-conv-starts-title">{t("conversation.starts.title")}</h2>
            <p className="mt-conv-starts-hint">{t("conversation.starts.hint")}</p>
            <ul className="mt-conv-starts-list">
                {StartKeys.map((key) => (
                    <li key={key}>
                        <MoltenButton
                            type="button"
                            variant="secondary"
                            onClick={() => onPick(t(`conversation.starts.${key}`))}
                            data-testid={`conversation-start-${key}`}
                        >
                            {t(`conversation.starts.${key}`)}
                        </MoltenButton>
                    </li>
                ))}
            </ul>
        </div>
    );
}
