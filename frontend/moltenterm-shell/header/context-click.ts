// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What each click of a header's context part opens: the sidebar's branch line did the same (FR-SHELL-160). Kept apart from
// the component so the clicks are tested without drawing the header. The CI/CD panel opens beside the panel whose header was
// clicked (#1844), on this computer's runs and on the commit the verdict is about (#2740): the verdict is the local CI's,
// so the panel's saved tab (GitHub's runs by default) is not where it leads.

import { fireAndForget } from "@/util/util";
import type { PanelOrigin } from "../app-panel-model";
import { openCicdTab } from "../mission/cicd-open";
import { openWebLink } from "../open-web-link";
import { openProjectOverview } from "../project/project-tab";
import type { HeaderContextPart } from "./header-model";

export function runContextClick(part: HeaderContextPart, origin: PanelOrigin) {
    switch (part.click) {
        case "overview":
            fireAndForget(openProjectOverview);
            return;
        case "ci":
            fireAndForget(() => openCicdTab("local", origin, part.sha));
            return;
        case "pr":
            fireAndForget(() => openWebLink(part.pr.url));
            return;
    }
}
