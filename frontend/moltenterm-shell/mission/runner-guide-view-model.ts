// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The guide to a machine of the project's own as a runner of its remote CI (#2982, FR-MC-051). The page, with the security
// notes first and the commands to copy, is in runner-guide-view.tsx, which loads when the first guide block mounts (#2846),
// so the entry carries the model alone.

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { atom } from "jotai";
import { lazyViewComponent } from "../lazy/view-lazy";
import { tAtom } from "./mission-i18n";
import { MoltentermRunnerGuideView, RunnerGuideIcon } from "./runner-guide-model";

export { MoltentermRunnerGuideView };

const LazyRunnerGuideView = lazyViewComponent(() => import("./runner-guide-view").then((m) => m.RunnerGuideView));

export class RunnerGuideViewModel implements ViewModel {
    viewType = MoltentermRunnerGuideView;
    blockId: string;
    nodeModel: BlockNodeModel;
    viewIcon = atom(RunnerGuideIcon);
    viewName = tAtom("mc.runnerGuide.viewName");
    noPadding = atom(true);

    constructor({ blockId, nodeModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.nodeModel = nodeModel;
    }

    get viewComponent(): ViewComponent {
        return LazyRunnerGuideView;
    }
}
