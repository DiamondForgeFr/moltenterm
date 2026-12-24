// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The dialog that shows a conversation while it is a preview (FR-CONV-002, #3069): the session's name as its title, the
// view in its body and Close under it. It draws what it is given, so the preview server shows it on invented data;
// conversation-host.tsx follows the session and opens it.

import { DialogFrame } from "../dialog-frame";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { ConversationState, sessionTitle } from "./conversation-model";
import { ConversationView } from "./conversation-view";

export function ConversationDialogView({
    state,
    onClose,
    onLink,
}: {
    state: ConversationState;
    onClose: () => void;
    onLink?: (url: string) => void;
}) {
    const t = useT();
    return (
        <DialogFrame
            role="conversation"
            title={sessionTitle(state.session) || t("conversation.title")}
            subtitle={t("conversation.subtitle")}
            subtitleWraps
            fill
            onEscape={onClose}
            onBackdrop={onClose}
            buttons={
                <MoltenButton
                    type="button"
                    variant="secondary"
                    className="rounded-4 py-1"
                    onClick={onClose}
                    data-testid="conversation-close"
                >
                    {t("conversation.close")}
                </MoltenButton>
            }
        >
            <ConversationView state={state} onLink={onLink} />
        </DialogFrame>
    );
}
