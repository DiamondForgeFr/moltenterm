// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { TabActivity, whileShown } from "../tab-activity";

export const PagesPollMs = 5000;

// The pages an agent shares are read again every few seconds, one call for each tab, pane and page of its workspace.
// They are a display and nothing waits on them, so a view that nobody sees stops asking (#2849); the one that shows
// again reads at once, as the scheduler runs an overdue job.
export function pollPages(
    load: () => void,
    activity: Pick<TabActivity, "every"> = TabActivity.getInstance()
): () => void {
    return activity.every(whileShown(PagesPollMs), load, "agent-info-pages");
}
