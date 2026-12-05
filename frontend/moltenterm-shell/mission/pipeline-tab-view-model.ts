// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The pipeline setup tab's model (FR-MC-038, #1150). The setup panel is in pipeline-tab-view.tsx, which loads when the
// first setup tab mounts (#2846), so the entry carries the model alone.

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { atom } from "jotai";
import { lazyViewComponent } from "../lazy/view-lazy";
import { tAtom } from "./mission-i18n";
import { MoltentermPipelineView, PipelineTabIcon } from "./pipeline-tab-model";

export { MoltentermPipelineView };

const LazyPipelineView = lazyViewComponent(() => import("./pipeline-tab-view").then((m) => m.PipelineView));

export class PipelineViewModel implements ViewModel {
    viewType = MoltentermPipelineView;
    blockId: string;
    nodeModel: BlockNodeModel;
    viewIcon = atom(PipelineTabIcon);
    viewName = tAtom("pipelineTab.viewName");
    noPadding = atom(true);

    constructor({ blockId, nodeModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.nodeModel = nodeModel;
    }

    get viewComponent(): ViewComponent {
        return LazyPipelineView;
    }
}
