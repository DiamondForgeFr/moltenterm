// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion's permission block (FR-SHELL-018, #2155, #2441, #2474): the request the agent waits on. One MoltenTerm
// holds for the companion is answered here (Allow, Deny, Answer in the terminal); one the deny list keeps for the
// developer, and any request only the transcript shows, send the developer to the terminal, which the agent's own
// prompt answers as it always did.

import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useState } from "react";
import { goToAgent } from "../agent-info/agent-info-hooks";
import type { AgentStateInfo } from "../agent-state-model";
import { shownRequest } from "../conversation/composer/composer-ask";
import { useFresh } from "../conversation/composer/composer-fresh";
import { useT } from "../i18n/i18n";
import { CompanionBlock } from "./companion-block";
import { ArrangeGhost } from "./companion-ghost";
import { CompanionView, permissionRequest } from "./companion-model";
import {
    PermissionRequestCard,
    permissionTerminalOf,
    PermitRequestCard,
    QuestionHeldCard,
} from "./companion-permission";
import { heldQuestionOfBlock, PermitDecision, requestOfBlock } from "./companion-permit-model";
import { PermitModel, usePermitState, useTick } from "./companion-permit-store";
import { SectionTiles } from "./companion-section-tiles";

export function PermissionBlock({
    target,
    view,
    agentState,
    lead,
}: {
    target: string;
    view: CompanionView;
    agentState: AgentStateInfo;
    // The agent's first name, "" when unknown.
    lead: string;
}) {
    const t = useT();
    const model = PermitModel.getInstance();
    const state = usePermitState();
    const watches = useAtomValue(model.watchesAtom);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const held = requestOfBlock(state, target);
    const question = heldQuestionOfBlock(state, target);
    const transcript = permissionRequest(view.pending, agentState?.state);
    const shown = question ?? held;
    // A request takes the place of another in this same card: a click aimed at the first must not answer the second.
    const { handlers, take } = useFresh(shown == null ? "" : `${shown.id}:${shown.state}`);
    const now = useTick(held?.state === "held");
    if (held == null && question == null && transcript == null) {
        return <ArrangeGhost key="permission" id="permission" kind="when" />;
    }
    const showTerminal = () => fireAndForget(() => goToAgent(permissionTerminalOf(target, agentState)));
    const answer = async (decision: PermitDecision) => {
        if (take() == null) {
            return;
        }
        setBusy(true);
        setError("");
        try {
            const result = await model.answer(shown, decision);
            if (result.status === "gone") {
                setError(t("companion.permit.gone"));
            } else if (result.status !== "answered") {
                setError(t("companion.permit.failed"));
            } else if (decision === "terminal") {
                showTerminal();
            }
        } catch (e) {
            console.log("permission gate: the answer failed", e);
            setError(t("companion.permit.failed"));
        }
        setBusy(false);
    };
    // A run that cannot be held (started before the update) says so under the way to the terminal.
    const watch = watches[target];
    const hint = watch != null && watch.available && !watch.holds ? t("companion.permit.restart") : "";
    return (
        <CompanionBlock
            key="permission"
            flowId="permission"
            tone="waiting"
            label={t(question != null ? "companion.questionRequest" : "companion.permissionRequest")}
            icon={SectionTiles.permission}
        >
            {shown != null ? (
                <div data-testid="companion-permit-fresh" {...handlers}>
                    {question != null ? (
                        <QuestionHeldCard
                            request={question}
                            t={t}
                            agent={lead}
                            busy={busy}
                            error={error}
                            onAnswer={answer}
                        />
                    ) : (
                        <PermitRequestCard
                            request={shownRequest(held)}
                            t={t}
                            agent={lead}
                            now={now}
                            busy={busy}
                            error={error}
                            onAnswer={answer}
                            onShowTerminal={showTerminal}
                        />
                    )}
                </div>
            ) : (
                <PermissionRequestCard
                    request={transcript}
                    t={t}
                    agent={lead}
                    onShowTerminal={showTerminal}
                    hint={hint}
                />
            )}
        </CompanionBlock>
    );
}
