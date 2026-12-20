// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Every block view Moltenterm adds, registered by Wave's block registry in one call so new views cost no Wave edit.

import { MoltentermOnboardingView, OnboardingViewModel } from "../moltenterm-onboarding/onboarding-view-model";
import { MoltentermBrowserView } from "./browser/browser-model";
import { BrowserViewModel } from "./browser/browser-view-model";
import { CompanionViewModel, MoltentermCompanionView } from "./companion/companion-view-model";
import { CicdViewModel, MoltentermCicdView } from "./mission/cicd-view-model";
import { LineMapViewModel, MoltentermLineMapView } from "./mission/line-map-view-model";
import { MoltentermPipelineView, PipelineViewModel } from "./mission/pipeline-tab-view-model";
import { MoltentermRunnerGuideView, RunnerGuideViewModel } from "./mission/runner-guide-view-model";
import { MoltentermMorphDesignView, MorphDesignViewModel } from "./morph-design/morph-design-view-model";
import { LegacyTimelineView, MoltentermProjectView } from "./project/project-model";
import { ProjectViewModel } from "./project/project-view-model";
import { MoltentermReviewAiView, ReviewAiViewModel } from "./review/review-ai-view-model";
import { MoltentermReviewView, ReviewViewModel } from "./review/review-view-model";
import { MoltentermReviewsView, ReviewsViewModel } from "./reviews/reviews-view-model";
import { MoltentermSessionsView, SessionsViewModel } from "./sessions/sessions-view-model";
import { MoltentermTipsView, TipsViewModel } from "./tips/tips-view-model";

export function registerMoltentermViews(registry: Map<string, ViewModelClass>) {
    registry.set(MoltentermBrowserView, BrowserViewModel);
    // wavesrv migrates saved Timeline blocks at start; one created later (a stale blockdef) shows the overview too.
    registry.set(LegacyTimelineView, ProjectViewModel);
    registry.set(MoltentermCicdView, CicdViewModel);
    registry.set(MoltentermCompanionView, CompanionViewModel);
    registry.set(MoltentermLineMapView, LineMapViewModel);
    registry.set(MoltentermProjectView, ProjectViewModel);
    registry.set(MoltentermOnboardingView, OnboardingViewModel);
    registry.set(MoltentermPipelineView, PipelineViewModel);
    registry.set(MoltentermRunnerGuideView, RunnerGuideViewModel);
    registry.set(MoltentermMorphDesignView, MorphDesignViewModel);
    registry.set(MoltentermReviewsView, ReviewsViewModel);
    registry.set(MoltentermReviewView, ReviewViewModel);
    registry.set(MoltentermReviewAiView, ReviewAiViewModel);
    registry.set(MoltentermSessionsView, SessionsViewModel);
    // Replaces Wave's tips view under its own view type, so Tips blocks saved earlier open MoltenTerm's (#534).
    registry.set(MoltentermTipsView, TipsViewModel);
}
