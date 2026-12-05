// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The mod design panel's model (FR-MORPH-019, DS-MORPH-016). The panel, with its steps, is in morph-design-view.tsx,
// which loads when the first design panel mounts (#2846), so the entry carries the model alone.

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { getWaveObjectAtom, makeORef } from "@/app/store/wos";
import { Atom, atom } from "jotai";
import { I18nModel } from "../i18n/i18n";
import { translate } from "../i18n/i18n-core";
import { lazyViewComponent } from "../lazy/view-lazy";
import {
    MoltentermMorphDesignView,
    MorphDesignPanelMetaKey,
    MorphDesignTabIcon,
    panelTitleOf,
    readMorphDesignTarget,
} from "./morph-design-model";

export { MoltentermMorphDesignView };

const LazyMorphDesignView = lazyViewComponent(() => import("./morph-design-view").then((m) => m.MorphDesignView));

export class MorphDesignViewModel implements ViewModel {
    viewType = MoltentermMorphDesignView;
    blockId: string;
    nodeModel: BlockNodeModel;
    viewIcon = atom(MorphDesignTabIcon);
    // "Conception · <mod>", following the interface language: the panel's title in its header, beside the agent.
    viewName: Atom<string>;
    noPadding = atom(true);

    constructor({ blockId, nodeModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.nodeModel = nodeModel;
        const blockAtom = getWaveObjectAtom<Block>(makeORef("block", blockId));
        this.viewName = atom((get) => {
            const locale = get(I18nModel.getInstance().localeAtom);
            const target = readMorphDesignTarget(get(blockAtom)?.meta?.[MorphDesignPanelMetaKey]);
            return panelTitleOf(target, (key, vars) => translate(locale, key, vars));
        });
    }

    get viewComponent(): ViewComponent {
        return LazyMorphDesignView;
    }
}
