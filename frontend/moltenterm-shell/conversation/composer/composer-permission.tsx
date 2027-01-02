// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent's permission request in the message field's place (FR-CONV-003, #3070, AC-3, AC-14): the companion's own card
// (companion-permission.tsx), with the same exact text, the same refusal of an Allow for a request shown cut or not read to its
// end, and the same two steps for a request that is always asked (#3221), inside the field's frame. Where the conversation
// shows the agent's own screen, the card never speaks of the terminal: what it cannot answer is answered on that screen. For an
// agent whose screen it does not read, a request the gate could not hold is the same card without the answers, with the way
// to the terminal.
//
// No key approves: the card binds no key at all, and an Allow needs a fresh click (or a key pressed on the control itself, once,
// after the card settled): an Enter or a Space that began before the card was drawn, or that repeats, never reaches it
// (composer-fresh.ts). The card takes no focus by itself and is no tab stop: the view puts the keyboard on the card's element
// (tabIndex -1), not on a control, when the card takes the place of a field that had it (composer-view.tsx), and so does a click
// that opens the risk or leaves it, so that the key that made it answers nothing in the next step. The text shown has its hidden characters as marks
// (composer-ask.ts), the control on it copies that text and nothing else, and what is answered is the request, by its id.

import { useAtomValue } from "jotai";
import { useRef } from "react";
import { PermitRequestCard } from "../../companion/companion-permission";
import { PermitDecision, PermitRequest } from "../../companion/companion-permit-model";
import { permitKey, progressOf, readToEnd, riskOpen } from "../../companion/companion-permit-steps";
import { useT } from "../../i18n/i18n";
import { CopyButton } from "../conversation-parts";
import { LiveTime } from "../conversation-step";
import { shownRequest } from "./composer-ask";
import { SecondStepSettleMs, SettleMs, useFresh } from "./composer-fresh";
import type { ComposerModel } from "./composer-model";
// The card's own rules live in the companion's dashboard styles; the conversation has them even when no companion is open.
import "../../companion/companion-dashboard.css";
import "./composer-ask.css";

export function PermissionSlot({
    model,
    request,
    name,
    now,
    noTerminal,
    cardRef,
}: {
    model: ComposerModel;
    request: PermitRequest;
    name: string;
    now: number;
    // The conversation shows the agent's own screen for what the card cannot answer.
    noTerminal: boolean;
    // The card's own element, which the view puts the keyboard on when the card takes the place of a field that had it.
    cardRef?: React.RefObject<HTMLDivElement>;
}) {
    const t = useT();
    const { permit } = model.card;
    const progress = progressOf(useAtomValue(permit.progressAtom), request);
    const risk = riskOpen(request, progress);
    const own = useRef<HTMLDivElement>(null);
    const root = cardRef ?? own;
    const { handlers, take } = useFresh(`${permitKey(request)}:${risk}`, risk ? SecondStepSettleMs : SettleMs);
    const onOpenRisk = () => {
        const gesture = take();
        if (gesture == null) {
            return;
        }
        model.card.openRiskFromCard(request, gesture);
        root.current?.focus();
    };
    const onLeaveRisk = () => {
        const gesture = take();
        if (gesture == null) {
            return;
        }
        model.card.leaveRiskFromCard(request, gesture);
        root.current?.focus();
    };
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
            ref={root}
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
                busy={progress.sending}
                read={readToEnd(request, progress)}
                risk={risk}
                onSeen={(part, seen) => permit.saw(request, part, seen)}
                onOpenRisk={onOpenRisk}
                onBack={onLeaveRisk}
                noTerminal={noTerminal}
                age={<LiveTime since={request.at} />}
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
