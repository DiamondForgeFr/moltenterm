// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Tips view's model (#534). The view itself, with the shortcuts list it draws, is in tips-view.tsx and loads when the
// first Tips block mounts (#2846), so the sidebar's pin can name the view without the entry carrying its page.

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { atom } from "jotai";
import { I18nModel, t } from "../i18n/i18n";
import { lazyViewComponent } from "../lazy/view-lazy";

export const MoltentermTipsView = "tips";

const LazyTipsView = lazyViewComponent(() => import("./tips-view").then((m) => m.TipsView));

export class TipsViewModel implements ViewModel {
    viewType = MoltentermTipsView;
    blockId: string;
    nodeModel: BlockNodeModel;
    viewIcon = atom("lightbulb");
    viewName = atom((get) => {
        get(I18nModel.getInstance().localeAtom);
        return t("tips.viewName");
    });
    noPadding = atom(true);

    constructor({ blockId, nodeModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.nodeModel = nodeModel;
    }

    get viewComponent(): ViewComponent {
        return LazyTipsView;
    }
}
