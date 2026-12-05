// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The context of a terminal's header (#2740, FR-SHELL-160) on invented data (the project shop-web): the project, the worktree
// chip, the branch with its ahead count and its yellow dot, the CI verdict as a Tag and the pull request, drawn by the app's own
// header (MoltenHeaderLead) inside Wave's header frame. ?w=N is the width of the panel in px (default 640; under 340 the header
// folds its buttons and the CI tag drops its word), ?state=success|failure|running|dirty shows one state (default all four),
// ?theme=light, ?lang=fr. The clicks open nothing here: there is no backend.

import "../../app/block/block.scss";
import { termContextParts } from "../../moltenterm-shell/header/header-model";
import { MoltenHeaderLead, type MoltenHeaderState } from "../../moltenterm-shell/header/panel-header";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import "../../moltenterm-shell/moltenterm-shell.css";
import { ciVerdictView } from "../../moltenterm-shell/status-bar-model";
import type { TreeMarker } from "../../moltenterm-shell/worktree-model";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Width = Number(query.get("w")) || 640;
const Only = query.get("state");
const Narrow = Width < 340;

const Sha = "3f9c2a1d5e7b8c04a6f1d2e3b4c5d6e7f8091a2b";

const Worktree: TreeMarker = {
    kind: "worktree",
    label: "cart-42",
    branch: "feature/42-cart",
    path: "/code/shop-web/.claude/worktrees/cart-42",
    linked: true,
    outside: false,
    colorClass: "text-violet-300 border-violet-400/50 bg-violet-400/10",
    icon: "code-fork",
    title: "Worktree cart-42 on feature/42-cart, linked to this terminal",
};

type Scene = {
    key: string;
    label: string;
    sub: string;
    worktree: boolean;
    branch: string;
    ahead: number;
    dirty: boolean;
    ci: string;
    pr: boolean;
};

const Scenes: Scene[] = [
    {
        key: "success",
        label: "Success",
        sub: "worktree, clean",
        worktree: true,
        branch: "feature/42-cart",
        ahead: 0,
        dirty: false,
        ci: "success",
        pr: true,
    },
    {
        key: "failure",
        label: "Failure",
        sub: "main tree, clean",
        worktree: false,
        branch: "develop",
        ahead: 0,
        dirty: false,
        ci: "failure",
        pr: false,
    },
    {
        key: "running",
        label: "Running",
        sub: "worktree, CI going",
        worktree: true,
        branch: "feature/42-cart",
        ahead: 0,
        dirty: false,
        ci: "running",
        pr: true,
    },
    {
        key: "dirty",
        label: "Dirty and ahead",
        sub: "↑2 and the dot, CI passed",
        worktree: false,
        branch: "develop",
        ahead: 2,
        dirty: true,
        ci: "success",
        pr: false,
    },
];

function stateOf(scene: Scene): MoltenHeaderState {
    return {
        blockId: `preview-${scene.key}`,
        title: Narrow ? "Terminal" : "Ada",
        titleHint: "",
        agentTitle: false,
        lockedFor: "",
        lockedName: "",
        local: true,
        remoteConnection: "",
        remoteTitle: "",
        context: termContextParts({
            folder: "/code/shop-web",
            projectName: "shop-web",
            projectTitle: "shop-web\n/code/shop-web",
            branch: scene.branch,
            branchTitle: `shop-web\n${scene.branch} at 3f9c2a1`,
            marker: scene.worktree ? Worktree : null,
            sha: Sha,
            ahead: scene.ahead,
            dirty: scene.dirty,
            ci: ciVerdictView(scene.ci),
            pr: scene.pr ? { number: 128, title: "Cart totals", url: "https://example.test/pull/128" } : undefined,
        }),
        model: Narrow ? "" : "Opus",
        modelTitle: "Opus",
        modelUnavailable: false,
        effort: Narrow ? "" : "high",
        effortTitle: "high",
        pill: null,
        working: false,
        termHeader: false,
        preview: false,
        openConnection: () => {},
    };
}

function EndIcons() {
    const icons = Narrow ? ["ellipsis", "sliders", "xmark"] : ["layer-group", "sliders", "expand", "xmark"];
    return (
        <div className="block-frame-end-icons">
            {icons.map((icon) => (
                <div key={icon} className="wave-iconbutton">
                    <i className={`fa fa-solid fa-${icon} text-secondary`} />
                </div>
            ))}
        </div>
    );
}

function PanelHeader({ scene }: { scene: Scene }) {
    return (
        <div
            className="block block-frame-default block-focused"
            style={{ width: Width, height: "auto" }}
            data-testid={`header-${scene.key}`}
        >
            <div className="block-frame-default-inner">
                <div className="block-frame-default-header" data-role="block-header">
                    <MoltenHeaderLead
                        state={stateOf(scene)}
                        iconElem={
                            <div className="block-frame-view-icon">
                                <i className="fa fa-solid fa-terminal" />
                            </div>
                        }
                        iconName="terminal"
                        iconColor=""
                        manageConnection={false}
                        localHostName=""
                        connBtnRef={{ current: null }}
                        preIcon={null}
                    />
                    <div className="grow" />
                    <EndIcons />
                </div>
                <div className="bg-[var(--mt-surface-term)] px-2.5 py-2 font-mono text-12 text-secondary">
                    ~/code/shop-web {scene.branch} $
                </div>
            </div>
        </div>
    );
}

export function HeaderContextPreview() {
    const shown = Scenes.filter((scene) => Only == null || Only === scene.key);
    return (
        <div className="flex flex-col gap-5 p-6" data-testid="header-context-preview">
            {shown.map((scene) => (
                <div key={scene.key} className="flex flex-col gap-1.5">
                    <div className="text-12 text-secondary">
                        {scene.label} <span className="text-muted">· {scene.sub}</span>
                    </div>
                    <PanelHeader scene={scene} />
                </div>
            ))}
        </div>
    );
}
