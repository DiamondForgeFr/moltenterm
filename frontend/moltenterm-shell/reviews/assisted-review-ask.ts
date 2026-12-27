// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Assisted review's confirmation (FR-REV-033), asked the same way wherever the developer starts it: a card of the
// Integration panel, and the Validate window's Explanation (FR-REV-038 AC3). The dialog answers "agent", "diff", or null
// when the developer cancels; the agent that would start is named once it is known.

import { fireAndForget } from "@/util/util";
import { CodingAgentChoice, codingAgentName, fetchCodingAgent } from "../coding-agent/coding-agent";
import { AssistedReviewAnswer, AssistedReviewModel, AssistedReviewRequest } from "./assisted-review-dialog";

export async function askAssistedReview(dir: string, req: AssistedReviewRequest): Promise<AssistedReviewAnswer> {
    const dialog = AssistedReviewModel.getInstance();
    const answer = dialog.ask(req);
    fireAndForget(async () => {
        const choice = await fetchCodingAgent(dir).catch((): CodingAgentChoice => null);
        dialog.nameAgent(req.number, choice?.agentname || codingAgentName(choice?.agent ?? ""));
    });
    return answer;
}
