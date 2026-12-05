// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The question asked in place before an agent starts past what this computer takes (#2770, FR-SHELL-161): the suite's
// inline confirm with the reason and two answers. Not now leaves nothing started; Start anyway starts the agent the
// surface was about to start. Nothing is drawn while there is no question.

import { globalStore } from "@/app/store/jotaiStore";
import { useAtomValue } from "jotai";
import { useEffect, useRef } from "react";
import { useT, useTCount } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { InlineConfirm } from "../suite/inline-confirm";
import { StartPrompt, startQuestionText } from "./agent-start-model";

export function AgentStartConfirm({ prompt, className }: { prompt: StartPrompt; className?: string }) {
    const t = useT();
    const tCount = useTCount();
    // The window's own store, as the prompt's models set it: Brokk's cards draw outside the app's provider.
    const question = useAtomValue(prompt.questionAtom, { store: globalStore });
    const notNowRef = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        if (question != null) {
            notNowRef.current?.focus();
        }
    }, [question]);
    if (question == null) {
        return null;
    }
    const text = startQuestionText(question, t, tCount);
    return (
        <InlineConfirm
            tone="warning"
            layout="stack"
            label={text}
            className={className}
            onEscape={() => prompt.answer(false)}
            data-testid="agent-start-confirm"
            actions={
                <>
                    <MoltenButton
                        ref={notNowRef}
                        variant="secondary"
                        size="sm"
                        type="button"
                        onClick={() => prompt.answer(false)}
                        data-testid="agent-start-not-now"
                    >
                        {t("agentStart.notNow")}
                    </MoltenButton>
                    <MoltenButton
                        variant="warning"
                        size="sm"
                        type="button"
                        onClick={() => prompt.answer(true)}
                        data-testid="agent-start-anyway"
                    >
                        {t("agentStart.anyway")}
                    </MoltenButton>
                </>
            }
        >
            <span className="text-primary">{text}</span>
        </InlineConfirm>
    );
}
