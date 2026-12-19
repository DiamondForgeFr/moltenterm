// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project overview's own cards (FR-MC-020, DS-MC-012), composed from Mission Control's panels, one home for each
// piece of information: the group strip of a product's member (group-strip.tsx, FR-MC-028), the next station band with
// the only copy of the actions (next-station-header.tsx: Run CI on develop, Build local, Release, Clean branches, each
// showing its plan before it runs), the branches on the line map, the "In progress" band of what runs (running-band.tsx,
// only while something runs, #2188), then the row of four cards (overview-cards.tsx): Next public release, Releases, Now
// and Project steps. They register like any contribution.

import { Activity, ListChecks, Rocket, Tag } from "lucide-react";
import { GroupStrip } from "./group-strip";
import { LineMapCard } from "./line-map-card";
import { NextStationHeader } from "./next-station-header";
import { NextReleaseCard, NowCard, ReleasesCard, StepsCard, StepsHint } from "./overview-cards";
import { hasOverviewSteps } from "./overview-cards-model";
import { ProjectCard } from "./project-cards";
import { ProjectCardProps } from "./project-context";
import { hasRcBlock, RcBlock } from "./rc-block";
import { RunningBand } from "./running-band";

export const RunningBandCardId = "moltenterm:running";

export const LineMapCardId = "moltenterm:linemap";

export const RcBlockCardId = "moltenterm:rc";

// The header and map slots frame themselves; the four cards of the row get the core's frame: a section block with the
// card's title and its icon (#2613).
export const BuiltinProjectCards: ProjectCard<ProjectCardProps>[] = [
    // The product around the linked project (FR-MC-028), above the band; nothing for a project in no product.
    { id: "moltenterm:group-strip", title: "Product", region: "header", order: 5, bare: true, component: GroupStrip },
    {
        id: "moltenterm:next-station",
        title: "Next station",
        region: "header",
        order: 10,
        bare: true,
        component: NextStationHeader,
    },
    { id: LineMapCardId, title: "Line map", region: "map", order: 10, bare: true, component: LineMapCard },
    // The open RC's fixes and carries (FR-REL-010), under the map; nothing without a release line open.
    {
        id: RcBlockCardId,
        title: "RC",
        region: "map",
        order: 20,
        bare: true,
        visible: hasRcBlock,
        component: RcBlock,
    },
    { id: RunningBandCardId, title: "In progress", region: "band", order: 10, bare: true, component: RunningBand },
    {
        id: "moltenterm:next-release",
        title: "Next public release",
        region: "cards",
        order: 10,
        icon: Rocket,
        component: NextReleaseCard,
    },
    {
        id: "moltenterm:releases",
        title: "Releases",
        region: "cards",
        order: 20,
        icon: Tag,
        component: ReleasesCard,
    },
    { id: "moltenterm:now", title: "Now", region: "cards", order: 30, icon: Activity, component: NowCard },
    {
        id: "moltenterm:steps",
        title: "Project steps",
        region: "cards",
        order: 40,
        icon: ListChecks,
        visible: (props) => hasOverviewSteps(props.pipeline),
        component: StepsCard,
    },
    {
        id: "moltenterm:steps-hint",
        title: "Project steps",
        region: "foot",
        order: 10,
        bare: true,
        component: StepsHint,
    },
];
