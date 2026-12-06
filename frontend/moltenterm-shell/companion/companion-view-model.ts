// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The agent companion's model (FR-SHELL-018). The panel is in companion-view.tsx, which loads when the first companion
// block mounts (#2846), so the entry carries the model alone.

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { getWaveObjectAtom, makeORef } from "@/app/store/wos";
import { atom, PrimitiveAtom } from "jotai";
import { I18nModel, t as translate } from "../i18n/i18n";
import { lazyViewComponent } from "../lazy/view-lazy";
import { CompanionTargetMetaKey, MoltentermCompanionView } from "./companion-model";

export { MoltentermCompanionView };

const LazyCompanionPanel = lazyViewComponent(() => import("./companion-view").then((m) => m.CompanionPanel));

export class CompanionViewModel implements ViewModel {
    viewType = MoltentermCompanionView;
    blockId: string;
    nodeModel: BlockNodeModel;
    viewIcon = atom("book-open");
    viewName = atom((get) => {
        get(I18nModel.getInstance().localeAtom);
        return translate("companion.viewName");
    });
    noPadding = atom(true);
    // The folder's sessions to pick from, opened by Choose from the folder's sessions, the session bar or the command
    // panel's Linked session (FR-SHELL-049).
    historyAtom = atom(false) as PrimitiveAtom<boolean>;
    // Launcher additions or persistent hook management, opened by the Integration badge.
    integrationAtom = atom(false) as PrimitiveAtom<boolean>;
    // The arranging mode, opened by the Arrange button of the session bar (#2395).
    arrangeAtom = atom(false) as PrimitiveAtom<boolean>;
    targetAtom = atom<string>((get) => {
        const block = get(getWaveObjectAtom<Block>(makeORef("block", this.blockId)));
        return (block?.meta?.[CompanionTargetMetaKey] as string) ?? null;
    });

    constructor({ blockId, nodeModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.nodeModel = nodeModel;
    }

    get viewComponent(): ViewComponent {
        return LazyCompanionPanel;
    }
}
