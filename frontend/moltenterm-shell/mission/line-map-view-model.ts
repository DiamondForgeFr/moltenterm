// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The line map full size's model (FR-MC-022). The map and its header are in line-map-view.tsx, which loads when the first
// block of this view mounts (#2846), so the entry carries the model alone.

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { atom } from "jotai";
import { lazyViewComponent } from "../lazy/view-lazy";
import { MoltentermLineMapView } from "./line-map-model";
import { tAtom } from "./mission-i18n";

export { MoltentermLineMapView };

const LazyLineMapFullView = lazyViewComponent(() => import("./line-map-view").then((m) => m.LineMapFullView));

export class LineMapViewModel implements ViewModel {
    viewType = MoltentermLineMapView;
    blockId: string;
    nodeModel: BlockNodeModel;
    viewIcon = atom("timeline");
    viewName = tAtom("mc.lineMap.viewName");
    noPadding = atom(true);

    constructor({ blockId, nodeModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.nodeModel = nodeModel;
    }

    get viewComponent(): ViewComponent {
        return LazyLineMapFullView;
    }
}
