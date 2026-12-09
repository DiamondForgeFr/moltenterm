// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The CI/CD workshop's model (FR-MC-025). The panel, with its Live, Jobs, History and Builds tabs, is in cicd-view.tsx,
// which loads when the first CI/CD block mounts (#2846), so the entry carries the model alone.

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { atom } from "jotai";
import { lazyViewComponent } from "../lazy/view-lazy";
import { CicdViewType } from "./cicd-open";
import { tAtom } from "./mission-i18n";

export const MoltentermCicdView = CicdViewType;

const LazyCicdView = lazyViewComponent(() => import("./cicd-view").then((m) => m.CicdView));

export class CicdViewModel implements ViewModel {
    viewType = MoltentermCicdView;
    blockId: string;
    nodeModel: BlockNodeModel;
    viewIcon = atom("list-check");
    viewName = tAtom("mc.cicd.viewName");
    noPadding = atom(true);

    constructor({ blockId, nodeModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.nodeModel = nodeModel;
    }

    get viewComponent(): ViewComponent {
        return LazyCicdView;
    }
}
