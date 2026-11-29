// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Usage action of the companion (FR-SHELL-026, DS-SHELL-029): the agent's own usage page, opened like any link of
// MoltenTerm's interface (openLink: the current tab's browser panel, FR-BRW-006). MoltenTerm reads nothing from it.

import { openLink } from "@/app/store/global";
import { fireAndForget } from "@/util/util";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { BlockTool } from "./companion-block";
import { CompanionView, usageAction } from "./companion-model";

export function openUsagePage(view: CompanionView, open: (url: string) => Promise<void> = openLink): boolean {
    const action = usageAction(view);
    if (action == null) {
        return false;
    }
    fireAndForget(() => open(action.url));
    return true;
}

export function UsageButton({
    view,
    variant = "bar",
}: {
    view: CompanionView;
    // The bar's compact "Usage" tool, or, under an empty state among its actions, a calm bordered button that names
    // the page it opens.
    variant?: "bar" | "button";
}) {
    const t = useT();
    const action = usageAction(view);
    if (action == null) {
        return null;
    }
    const content = (
        <>
            <i className="fa fa-solid fa-gauge" aria-hidden="true" />
            <span>{variant === "button" ? action.title : t("companion.usage.button")}</span>
        </>
    );
    if (variant === "button") {
        return (
            <MoltenButton
                type="button"
                variant="secondary"
                data-tip={action.title}
                aria-label={action.title}
                onClick={(e) => {
                    // The block's own click handler would take the focus back from the browser panel the page opens
                    // in, and the two blocks would trade it forever (React error 185).
                    e.stopPropagation();
                    openUsagePage(view);
                }}
                className="mt-1 inline-flex h-row items-center gap-1.5 py-0"
                data-testid="companion-usage"
            >
                {content}
            </MoltenButton>
        );
    }
    // BlockTool stops the click too, for the same reason.
    return (
        <BlockTool label={action.title} onClick={() => openUsagePage(view)} testId="companion-usage">
            {content}
        </BlockTool>
    );
}
