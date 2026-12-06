// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project view's model (FR-MC-020, DS-MC-012). The overview, with its cards, is in project-view.tsx, which loads when
// the first Project block mounts (#2846), so the entry carries the model alone. The built-in cards register when it loads.

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { atom } from "jotai";
import { I18nModel, t } from "../i18n/i18n";
import { lazyViewComponent } from "../lazy/view-lazy";
import { MoltentermProjectView } from "./project-model";

const LazyProjectView = lazyViewComponent(() => import("./project-view").then((m) => m.ProjectView));

export class ProjectViewModel implements ViewModel {
    viewType = MoltentermProjectView;
    blockId: string;
    nodeModel: BlockNodeModel;
    viewIcon = atom("gauge");
    viewName = atom((get) => {
        get(I18nModel.getInstance().localeAtom);
        return t("project.viewName");
    });
    noPadding = atom(true);

    constructor({ blockId, nodeModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.nodeModel = nodeModel;
    }

    get viewComponent(): ViewComponent {
        return LazyProjectView;
    }
}
