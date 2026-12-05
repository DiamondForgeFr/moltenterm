// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Review tab's model (FR-REV-002, DS-REV-012). The tab's page, the files tree and the diff, is in review-view.tsx,
// which loads when the first Review tab mounts (#2846), so the entry carries the model alone.

import { lazyViewComponent } from "../lazy/view-lazy";
import { MoltentermReviewView } from "./review-model";
import { ReviewTabModel } from "./review-tab-model";

export { MoltentermReviewView };

const LazyReviewView = lazyViewComponent(() => import("./review-view").then((m) => m.ReviewView));

export class ReviewViewModel extends ReviewTabModel {
    get viewComponent(): ViewComponent {
        return LazyReviewView;
    }
}
