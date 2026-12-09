// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Review tab's AI panel model (DS-REV-012). The panel, with the briefing, the questions and the comments, is in
// review-ai-view.tsx, which loads when the first AI panel mounts (#2846), so the entry carries the model alone.

import type { BlockNodeModel } from "@/app/block/blocktypes";
import { globalStore } from "@/app/store/jotaiStore";
import * as WOS from "@/app/store/wos";
import { atom, Atom } from "jotai";
import { I18nModel, t as translate } from "../i18n/i18n";
import { loadMarkdown } from "../lazy/markdown-lazy";
import { lazyViewComponent } from "../lazy/view-lazy";
import { ReviewPrInfo, ReviewPrMetaKey } from "./review-client";
import { MoltentermReviewAiView, reviewKey } from "./review-model";
import { ReviewTabModel, ReviewTabModels } from "./review-tab-model";

export { MoltentermReviewAiView };

// The briefing, the answers and the comments of the panel are Markdown: its renderer loads with the panel, under the
// block's loader, so the first briefing does not wait for it.
const LazyReviewAiView = lazyViewComponent(() => import("./review-ai-view").then((m) => m.ReviewAiView), loadMarkdown);

export class ReviewAiViewModel implements ViewModel {
    viewType = MoltentermReviewAiView;
    blockId: string;
    nodeModel: BlockNodeModel;
    viewIcon = atom("sparkles");
    viewName: Atom<string>;
    noPadding = atom(true);
    prAtom: Atom<ReviewPrInfo>;
    // The Review tab's model of the PR (its review block), null while it is not mounted.
    reviewAtom: Atom<ReviewTabModel>;
    // The running session's terminal, whose agent the command panel's Agent section drives (#916); null without one.
    agentBlockIdAtom: Atom<string>;

    constructor({ blockId, nodeModel }: ViewModelInitType) {
        this.blockId = blockId;
        this.nodeModel = nodeModel;
        const blockAtom = WOS.getWaveObjectAtom<Block>(WOS.makeORef("block", blockId));
        this.prAtom = atom((get) => (get(blockAtom)?.meta?.[ReviewPrMetaKey] as ReviewPrInfo) ?? null);
        this.viewName = atom((get) => {
            const pr = get(this.prAtom);
            get(I18nModel.getInstance().localeAtom);
            return pr ? translate("review.ai.viewNamePr", { number: pr.number }) : translate("review.ai.viewName");
        });
        this.reviewAtom = atom((get) => {
            const pr = get(this.prAtom);
            return pr == null ? null : (get(ReviewTabModels).get(reviewKey(pr.repo, pr.number)) ?? null);
        });
        this.agentBlockIdAtom = atom((get) => {
            const review = get(this.reviewAtom);
            const ai = review == null ? null : get(review.aiAtom);
            return ai?.status === "running" ? (ai.session?.blockid ?? null) : null;
        });
    }

    showAgentBlock() {
        globalStore.get(this.reviewAtom)?.showSessionTerminal();
    }

    get viewComponent(): ViewComponent {
        return LazyReviewAiView;
    }
}
