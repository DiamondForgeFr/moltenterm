// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the developer already has in front of them (FR-BOSS-009, AC63 and AC64, #2166; FR-BOSS-014, AC120): an event's
// source is in view when it is shown in this tab view while the view is the active one of the focused window
// (AgentSeenView, from makeSeenViewAtom in agent-seen.ts). Brokk does not come for it and no toast tells it. A pull
// request's card, an Info notification of a pane and the card of an agent that finished are seen; an agent that waits or
// stopped, a question and a hand-off request stay listed (brokk-seen.ts, notification-settle.ts). Pure, so the rule is
// tested without a window.
//
// It is part of the bubble's up-front JavaScript: it imports nothing of the portrait.

import type { AgentSeenView } from "./agent-state-model";
import { checkGoToTerminal, ClickActionId, MoltentermNotification } from "./notifications-model";
import { checkQuestion } from "./toast-model";

export const NothingInView: AgentSeenView = { active: false, blockIds: [], focusedBlockId: null };

const BlockPrefixes = ["agent:", "finished:"];
const PrPrefixes = ["ci:", "ready:", "unblock:"];

// must match ReviewsCardGesture in reviews/reviews-card-gesture.ts, kept apart so that this rule does not load the panel
const ReviewsCardGesture = "reviews:card";

// The project folder of a pull request's key ("ci:<dir>:<number>"): a folder may hold a colon itself.
function prDirOf(rest: string): string {
    const at = rest.lastIndexOf(":");
    return at <= 0 ? "" : rest.slice(0, at);
}

function trimmedDir(dir: string): string {
    return (dir ?? "").replace(/[\\/]+$/, "");
}

// The Integration panel of this project is among the blocks of the view.
export function projectInView(dir: string, view: AgentSeenView): boolean {
    const wanted = trimmedDir(dir);
    return !!view?.active && wanted !== "" && (view.prDirs ?? []).some((shown) => trimmedDir(shown) === wanted);
}

// The source of one of Brokk's events is in view: the pane of the agent, or the Integration panel that lists the pull
// request. An event of no surface (a download, the update, the plan usage) is never in view.
export function eventSourceInView(key: string, view: AgentSeenView): boolean {
    if (!view?.active || typeof key !== "string") {
        return false;
    }
    for (const prefix of BlockPrefixes) {
        if (key.startsWith(prefix)) {
            return (view.blockIds ?? []).includes(key.slice(prefix.length));
        }
    }
    for (const prefix of PrPrefixes) {
        if (key.startsWith(prefix)) {
            return projectInView(prDirOf(key.slice(prefix.length)), view);
        }
    }
    return false;
}

// The project folder a pull request's notification stands for, "" when it is no pull request's: whatever its kind (blocked
// in the merge queue, changed after validation, CI failed, merged), the card is opened by the notification's own click
// action (#1130), which carries the folder. Its key names the folder only as a hash.
export function prCardDir(entry: Pick<MoltentermNotification, "actions">): string {
    const action = entry?.actions?.find(
        (a) => a.id === ClickActionId && a.kind === "gesture" && a.gesture === ReviewsCardGesture
    );
    const dir = action?.args?.dir;
    return typeof dir === "string" ? dir : "";
}

// A notification's source is in view: the pane it names, or the Integration panel of the project of the pull request it
// is about.
export function notificationInView(
    entry: Pick<MoltentermNotification, "blockid" | "actions">,
    view: AgentSeenView
): boolean {
    if (!view?.active) {
        return false;
    }
    if (!!entry?.blockid && (view.blockIds ?? []).includes(entry.blockid)) {
        return true;
    }
    return projectInView(prCardDir(entry), view);
}

// A pull request's notification the developer saw (FR-BOSS-014, AC120): the Integration panel of its project is in view.
// What asks for an answer is not settled by looking at it (FR-BOSS-009, AC16.2): a question answered by its own buttons,
// an agent that waits or stopped. A card that only says where to go, the blocked pull request's, is the pull request.
export function prCardSeenInView(entry: MoltentermNotification, view: AgentSeenView): boolean {
    return (
        entry != null &&
        entry.resolved == null &&
        entry.archived == null &&
        !checkQuestion(entry) &&
        !checkGoToTerminal(entry) &&
        projectInView(prCardDir(entry), view)
    );
}

function sameItems(a: string[], b: string[]): boolean {
    const x = a ?? [];
    const y = b ?? [];
    return x.length === y.length && x.every((value, i) => value === y[i]);
}

// The same blocks and projects in view: the focused block does not matter to what is in view.
export function sameSourcesInView(a: AgentSeenView, b: AgentSeenView): boolean {
    return (
        a === b ||
        (a != null &&
            b != null &&
            !!a.active === !!b.active &&
            sameItems(a.blockIds, b.blockIds) &&
            sameItems(a.prDirs, b.prDirs))
    );
}
