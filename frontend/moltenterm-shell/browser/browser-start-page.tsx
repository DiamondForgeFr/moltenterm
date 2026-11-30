// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// MoltenTerm's start page (FR-SHELL-111): drawn over a browser panel whose repository page has no repository to show,
// a project without a GitHub remote or a workspace without a project. It shows the project's README when its folder
// has one, otherwise what the view is for.

import { Markdown } from "@/app/element/markdown";
import { atoms } from "@/app/store/global";
import { useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { EmptyState } from "../empty-state";
import { useT } from "../i18n/i18n";
import { PaneOverlay } from "../suite/pane-overlay";
import { PanelToolbar } from "../suite/panel-toolbar";
import { pathBaseName, readWorkspaceProject } from "../workspace-project";
import { findProjectRoot, readReadme } from "../workspace-project-store";
import { startPageHintKey } from "./browser-start-hint";

type ReadmeState = { dir: string; text: string; repo: boolean };

export function BrowserStartPage() {
    const t = useT();
    const ws = useAtomValue(atoms.workspace);
    const dir = readWorkspaceProject(ws).repo;
    const [readme, setReadme] = useState<ReadmeState>(null);
    useEffect(() => {
        if (!dir) {
            return;
        }
        let live = true;
        Promise.all([readReadme(dir), findProjectRoot(dir)]).then(([text, repo]) => {
            if (live) {
                setReadme({ dir, text: text ?? "", repo: !!repo });
            }
        });
        return () => {
            live = false;
        };
    }, [dir]);
    const loaded = !dir || readme?.dir === dir;
    const text = dir && readme?.dir === dir ? readme.text : "";
    return (
        <PaneOverlay
            tone="page"
            level={1}
            className="molten-browser-start flex flex-col"
            data-testid="browser-start-page"
        >
            {!loaded ? null : text ? (
                <>
                    <PanelToolbar size="meta" className="gap-1.5 text-muted">
                        <i className="fa fa-solid fa-book-open text-11" />
                        <span className="truncate">{t("browser.start.readme", { project: pathBaseName(dir) })}</span>
                    </PanelToolbar>
                    <Markdown
                        text={text}
                        className="min-h-0 flex-1"
                        contentClassName="px-4 py-3"
                        resolveOpts={{ connName: "local", baseDir: dir }}
                    />
                </>
            ) : (
                <EmptyState
                    icon="compass-drafting"
                    title={t("browser.start.title")}
                    hint={t(startPageHintKey(dir, readme?.repo ?? false))}
                    testId="browser-start-empty"
                />
            )}
        </PaneOverlay>
    );
}
