// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent's permission request in the message field's place (FR-CONV-003, #3070, AC-3, AC-14): the companion's own card
// (companion-permission.tsx), with the same exact text, the same refusal of an Allow for a request shown cut, the same three
// answers and the same time left, inside the field's frame. A request the gate keeps for the terminal (the deny list, no budget,
// its time passed) is the same card without the answers: what it says and the way there.
//
// No key approves: the card binds no key at all, and an Allow needs a fresh click (or a key pressed on the control itself, once,
// after the card settled): an Enter or a Space that began before the card was drawn, or that repeats, never reaches it
// (composer-fresh.ts). The card takes no focus by itself and is no tab stop: the view puts the keyboard on the card's element
// (tabIndex -1), not on a control, when the card takes the place of a field that had it (composer-view.tsx). The text shown has its hidden characters as marks
// (composer-ask.ts), the control on it copies that text and nothing else, and what is answered is the request, by its id.

import { useAtomValue } from "jotai";
import { PermitRequestCard } from "../../companion/companion-permission";
import { PermitDecision, PermitRequest } from "../../companion/companion-permit-model";
import { useT } from "../../i18n/i18n";
import { CopyButton } from "../conversation-parts";
import { shownRequest } from "./composer-ask";
import { stepOf } from "./composer-card";
import { useFresh } from "./composer-fresh";
import type { ComposerModel } from "./composer-model";
// The card's own rules live in the companion's dashboard styles; the conversation has them even when no companion is open.
import "../../companion/companion-dashboard.css";
import "./composer-ask.css";

export function PermissionSlot({
    model,
    request,
    name,
    now,
    cardRef,
}: {
    model: ComposerModel;
    request: PermitRequest;
    name: string;
    now: number;
    // The card's own element, which the view puts the keyboard on when the card takes the place of a field that had it.
    cardRef?: React.RefObject<HTMLDivElement>;
}) {
    const t = useT();
    const step = stepOf(useAtomValue(model.card.stepAtom), request);
    const { handlers, take } = useFresh(`${request.id}:${request.state}`);
    const onPermitAnswer = (decision: PermitDecision) => {
        const gesture = take();
        if (gesture == null) {
            return;
        }
        model.card.decideFromCard(request, decision, gesture);
    };
    const onShowTerminal = () => model.goToTerminal();
    return (
        <div
            ref={cardRef}
            className="mt-composer-box mt-ask-permission"
            role="group"
            tabIndex={-1}
            aria-label={t("conversation.composer.permissionGroup", { name })}
            data-testid="composer-permission"
            {...handlers}
        >
            <PermitRequestCard
                request={shownRequest(request)}
                t={t}
                agent={name}
                now={now}
                busy={step.sent}
                onAnswer={onPermitAnswer}
                onShowTerminal={onShowTerminal}
                variant="conversation"
                renderCopy={(text) => (
                    <CopyButton
                        text={text}
                        marked
                        label={t("conversation.copy.command")}
                        testId="composer-permission-copy"
                    />
                )}
            />
        </div>
    );
}
