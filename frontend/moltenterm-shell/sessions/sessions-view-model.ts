// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Sessions view's model (FR-SHELL-020). The table, its keyboard and its dialogs are in sessions-view.tsx, which loads
// when the first Sessions block mounts (#2846), so the entry carries the model alone.

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { atom } from "jotai";
import { I18nModel, t as translate } from "../i18n/i18n";
import { lazyViewComponent } from "../lazy/view-lazy";
import { MoltentermSessionsView } from "./sessions-model";

export { MoltentermSessionsView };

const LazySessionsView = lazyViewComponent(() => import("./sessions-view").then((m) => m.SessionsView));

export class SessionsViewModel implements ViewModel {
    viewType = MoltentermSessionsView;
    blockId: string;
    nodeModel: BlockNodeModel;
    viewIcon = atom("layer-group");
    viewName = atom((get) => {
        get(I18nModel.getInstance().localeAtom);
        return translate("sessions.title");
    });
    noPadding = atom(true);

    constructor({ blockId, nodeModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.nodeModel = nodeModel;
    }

    get viewComponent(): ViewComponent {
        return LazySessionsView;
    }
}
