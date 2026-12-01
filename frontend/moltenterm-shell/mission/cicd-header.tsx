// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD panel's header on one line (#2696, epic #2693): the project and its branch, the link to Project, the panel's
// tabs and the refresh. The tabs are the suite's compact tab strip: under 48 rem of the panel's own width they keep their
// icons and their words become their names and tips. Kept apart from the view so the preview server draws it alone.

import { fireAndForget } from "@/util/util";
import { Activity, Boxes, History, ListChecks } from "lucide-react";
import { useT } from "../i18n/i18n";
import { openMoltentermView } from "../open-view";
import { useNewViewHint, usePanelOrigin } from "../panel-cta";
import { MoltentermProjectView } from "../project/project-model";
import { MoltenButton } from "../suite/button";
import { SegmentedControl } from "../suite/controls";
import type { CicdTabId } from "./cicd-tabs";
import { ActiveProject, MissionHeader } from "./mission-frame";
import type { MissionSnapshot } from "./mission-model";

// The panel's four tabs (#2699): Live opens first (#2696), then Jobs, History and Builds and releases. The tab model is
// cicd-tabs.ts, which also lands the names the panel had before (CI local, CI remote, CD) on these.
export const CicdTabs: readonly { id: CicdTabId; labelKey: string; icon: typeof Activity }[] = [
    { id: "live", labelKey: "mc.cicd.tab.live", icon: Activity },
    { id: "jobs", labelKey: "mc.cicd.tab.jobs", icon: ListChecks },
    { id: "history", labelKey: "mc.cicd.tab.history", icon: History },
    { id: "builds", labelKey: "mc.cicd.tab.builds", icon: Boxes },
];

// The overview the view already shows, else beside this panel, in the same view (#1844, FR-SHELL-139 AC13).
function ProjectLink() {
    const t = useT();
    const origin = usePanelOrigin();
    const hint = useNewViewHint();
    return (
        <MoltenButton
            variant="ghost"
            type="button"
            onClick={(e) => fireAndForget(() => openMoltentermView(MoltentermProjectView, origin(e)))}
            className="flex shrink-0 items-center gap-1.5 px-2 py-1"
            data-tip={hint(t("mc.cicd.projectLinkTitle"))}
        >
            <i className="fa fa-solid fa-diagram-project text-11" />
            {t("mc.cicd.project")}
        </MoltenButton>
    );
}

export function CicdHeader({
    project,
    snapshot,
    refresh,
    tab,
    setTab,
}: {
    project: ActiveProject;
    snapshot: MissionSnapshot;
    refresh: () => void;
    tab: CicdTabId;
    setTab: (tab: CicdTabId) => void;
}) {
    const t = useT();
    return (
        <MissionHeader project={project} snapshot={snapshot} onRefresh={refresh} oneLine>
            <ProjectLink />
            <SegmentedControl
                variant="tabs"
                label={t("mc.cicd.frameTitle")}
                compact
                segments={CicdTabs.map((entry) => ({
                    value: entry.id,
                    label: t(entry.labelKey),
                    mark: <entry.icon className="size-3.5 shrink-0" aria-hidden />,
                }))}
                selected={tab}
                onSelect={setTab}
            />
        </MissionHeader>
    );
}
