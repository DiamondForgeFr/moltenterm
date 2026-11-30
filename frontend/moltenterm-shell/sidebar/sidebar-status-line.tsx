// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The status line at the foot of the sidebar: the window's only status bar, with the update notices and the
// build badge.

import { UpdateStatusBanner } from "@/app/tab/updatebanner";
import { cn } from "@/util/util";
import { ContextRibbonHost } from "../contexts/ribbon-host";
import { useT } from "../i18n/i18n";
import { ReleaseNotesModel } from "../releases/release-notes-store";
import { ChannelClasses, useStatusBarView } from "../status-bar";
import { ReleaseUpdateHost } from "../update/release-update-host";
import { GoldUpdateButton } from "../update/update-dialog";
import { WorkspaceRailEntry } from "../workspace-rail-model";
import { buildLetterKey } from "./sidebar-model";

// The floating panel keeps this line although Arc shows none there (#1293): with the sidebar on it is the window's only
// status bar, and the update notices and the build badge live nowhere else. The context's ribbon is on its left, out of
// the sidebar's edge (FR-SHELL-159); the branch, CI and pull request it showed live in each panel's header (FR-SHELL-160).
export function StatusLine({ entries }: { entries: WorkspaceRailEntry[] }) {
    const t = useT();
    const view = useStatusBarView();
    return (
        <div
            className="flex shrink-0 items-center justify-between gap-2 pr-1 pl-0 font-mono text-11 whitespace-nowrap text-muted"
            data-testid="sidebar-status-line"
        >
            <span className="mt-ribbon-slot">
                <ContextRibbonHost mode="sidebar" entries={entries} />
            </span>
            <span className="flex shrink-0 items-center gap-1 font-sans">
                <UpdateStatusBanner />
                <GoldUpdateButton />
                <ReleaseUpdateHost />
                <button
                    type="button"
                    data-tip={`${view.tooltip}\n\n${t("status.build.releaseNotes")}`}
                    aria-label={t("status.build.badgeLabel", { badge: view.badge })}
                    data-testid="build-badge"
                    onClick={() => ReleaseNotesModel.getInstance().open()}
                    className={cn(
                        "mt-sb-build inline-flex h-[18px] w-5 shrink-0 cursor-pointer items-center justify-center rounded-4 border-[1.5px] bg-transparent font-mono text-11 font-semibold",
                        ChannelClasses[view.channel]
                    )}
                >
                    {t(buildLetterKey(view.channel))}
                </button>
            </span>
        </div>
    );
}
