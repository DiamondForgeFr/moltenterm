// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Reviews view's model (FR-REV-001, DS-REV-012). The list, its sections and its cards are in reviews-view.tsx, which
// loads when the first Reviews block mounts (#2846), so the entry carries the model alone; the sidebar and the cards of
// other views read the stores (reviews-store.ts, reviews-model.ts), never the view.

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { atom, Atom } from "jotai";
import { I18nModel, t as translate } from "../i18n/i18n";
import { lazyViewComponent } from "../lazy/view-lazy";
import { MoltentermReviewsView } from "./reviews-model";
import { OwnersFilter } from "./reviews-owners-filter";

export { MoltentermReviewsView };

const LazyReviewsView = lazyViewComponent(() => import("./reviews-view").then((m) => m.ReviewsView));

export class ReviewsViewModel implements ViewModel {
    viewType = MoltentermReviewsView;
    blockId: string;
    nodeModel: BlockNodeModel;
    viewIcon = atom("code-pull-request");
    viewName = atom((get) => {
        get(I18nModel.getInstance().localeAtom);
        return translate("reviews.viewName");
    });
    noPadding = atom(true);
    // The owners filter lives in the panel's header (FR-REV-034 AC12): the funnel among the icon buttons, the names
    // next to the title.
    owners: OwnersFilter;
    endIconButtons: Atom<IconButtonDecl[]>;
    viewText: Atom<HeaderElem[]>;

    constructor({ blockId, nodeModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.nodeModel = nodeModel;
        this.owners = new OwnersFilter(blockId);
        this.endIconButtons = this.owners.buttonsAtom;
        this.viewText = this.owners.textAtom;
    }

    get viewComponent(): ViewComponent {
        return LazyReviewsView;
    }
}
