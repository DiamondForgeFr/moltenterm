// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion's permission block (FR-SHELL-018, #2155, #2441, #2474): the request the agent waits on. One MoltenTerm
// holds for the companion is answered here (Allow, Deny, Answer in the terminal), by the same steps as in the conversation: a
// request that is always asked shows its risk before its yes (companion-permit-steps.ts, #3221). One the gate could not hold,
// and any request only the transcript shows, send the developer to the terminal, which the agent's own prompt answers as it
// always did.

import { globalStore } from "@/app/store/jotaiStore";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useRef, useState } from "react";
import { goToAgent } from "../agent-info/agent-info-hooks";
import type { AgentStateInfo } from "../agent-state-model";
import { shownRequest } from "../conversation/composer/composer-ask";
import { Gesture, SecondStepSettleMs, SettleMs, useFresh } from "../conversation/composer/composer-fresh";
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
import { permitKey, PermitSaid, PermitSteps, progressOf, readToEnd, riskOpen } from "./companion-permit-steps";
import { PermitModel, usePermitState, useTick } from "./companion-permit-store";
import { SectionTiles } from "./companion-section-tiles";

const SaidKeys: Record<PermitSaid, string> = {
    "": "",
    gone: "companion.permit.gone",
    again: "companion.permit.again",
    failed: "companion.permit.failed",
    unreachable: "companion.permit.failed",
};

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
    const [said, setSaid] = useState<{ of: string; what: PermitSaid }>({ of: "", what: "" });
    const terminal = useRef(target);
    terminal.current = target;
    const root = useRef<HTMLDivElement>(null);
    const [steps] = useState(() => {
        const newest = () => {
            const now = globalStore.get(model.stateAtom);
            return heldQuestionOfBlock(now, terminal.current) ?? requestOfBlock(now, terminal.current);
        };
        return new PermitSteps({
            request: newest,
            now: () => Date.now(),
            confirm: (request) => model.confirm(request),
            answer: (request, decision, word) => model.answer(request, decision, undefined, word),
            say: (what) => setSaid({ of: terminal.current, what }),
            live: () => true,
        });
    });
    const kept = useAtomValue(steps.progressAtom);
    const held = requestOfBlock(state, target);
    const question = heldQuestionOfBlock(state, target);
    const transcript = permissionRequest(view.pending, agentState?.state);
    const shown = question ?? held;
    // A request takes the place of another in this same card: a click aimed at the first must not answer the second.
    const progress = progressOf(kept, shown);
    const risk = riskOpen(shown, progress);
    const { handlers, take } = useFresh(`${permitKey(shown)}:${risk}`, risk ? SecondStepSettleMs : SettleMs);
    const now = useTick(held?.state === "held");
    if (held == null && question == null && transcript == null) {
        return <ArrangeGhost key="permission" id="permission" kind="when" />;
    }
    const showTerminal = () => fireAndForget(() => goToAgent(permissionTerminalOf(target, agentState)));
    const busy = progress.sending;
    const error = said.what !== "" && said.of === target ? t(SaidKeys[said.what]) : "";
    const answer = async (decision: PermitDecision) => {
        const gesture = take();
        if (decision === "allow") {
            await steps.allow(shown, gesture);
        } else if (decision === "deny") {
            await steps.deny(shown, gesture);
        } else if (decision === "terminal" && (await steps.giveBack(shown, gesture))) {
            showTerminal();
        }
    };
    // The keyboard goes to the card itself: the key that changed the step answers nothing in the next one.
    const turn = (step: (gesture: Gesture) => void) => {
        const gesture = take();
        if (gesture != null) {
            step(gesture);
            root.current?.focus();
        }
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
                <div
                    ref={root}
                    tabIndex={-1}
                    className="outline-none"
                    data-testid="companion-permit-fresh"
                    {...handlers}
                >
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
                            read={readToEnd(held, progress)}
                            risk={risk}
                            onSeen={(part, seen) => steps.saw(held, part, seen)}
                            onOpenRisk={() => turn((gesture) => void steps.openRisk(held, gesture))}
                            onBack={() => turn((gesture) => steps.back(held, gesture))}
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
