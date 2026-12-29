// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the window says of a write of the priorities that the engine refused (#2986, FR-MC-055). The engine sends a status, and
// for a refusal a code with its arguments (pkg/molten/scheduler, the Refused* constants): the sentence is worded here, in the
// interface language, never read from the engine, whose English is for agents and the logs.

import { hasKey } from "../i18n/i18n-core";
import type { SetAnswer } from "./queue-model";

type Words = (key: string, vars?: Record<string, string | number>) => string;

// Why a write was refused, as a short sentence: "Priority 2: a share is between 0 and 90 %." A code this window does not know
// says that the priorities were refused, with no reason.
export function refusalReason(answer: SetAnswer, t: Words): string {
    const key = `queue.answer.refused.${answer?.code ?? ""}`;
    if (!hasKey(key)) {
        return t("queue.answer.refused.other");
    }
    return t(key, answer.args ?? {});
}

// The sentence for a write that was not saved: the status's own, and for an invalid list the reason beside it. A missing
// answer (the call itself failed) is the "failed" one.
export function answerText(answer: SetAnswer, t: Words): string {
    if (answer?.status === "invalid") {
        return t("queue.answer.invalid", { reason: refusalReason(answer, t) });
    }
    return t(`queue.answer.${answer?.status ?? "failed"}`);
}
