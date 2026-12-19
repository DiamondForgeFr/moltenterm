// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Every surface that draws the suite's section blocks (#2625), with its real components on invented data, so a change to
// the blocks can be looked at everywhere without an app instance. One surface per page:
// ?surface=settings&section=<id> a Settings page (general, appearance, terminal, agents, browser, mission, secrets...),
// ?surface=settings-reveal&section=<id> the same page with its first setting revealed by a search (the turning light),
// ?surface=hooks the agent hooks dialog, ?surface=trust the mod trust dialog, ?surface=morph the Morph design steps,
// ?surface=release the release setup ("Your way of publishing"), ?surface=workspace the workspace sheet (its danger
// zone at the bottom), ?surface=project-sheet the project sheet, ?surface=bookmark the bookmark popover
// (&view=elsewhere: "Elsewhere"). ?theme=light, ?lang=fr.
// Nothing is saved: there is no backend here.

import { mockObjectForPreview } from "@/app/store/wos";
import { PreviewClientId, PreviewTabId, PreviewWindowId, PreviewWorkspaceId } from "@/preview/mock/mockwaveenv";
import { useEffect, useMemo, useState } from "react";
import { MoltenTrustDialog, MoltenTrustModel } from "../../molten/molten-trust";
import type { AgentHookOffer } from "../../moltenterm-shell/agent-hooks-model";
import { AgentHookOfferDialog } from "../../moltenterm-shell/agent-hooks-ui";
import { BookmarkPopover } from "../../moltenterm-shell/browser/bookmark-popover";
import type { PopoverRequest } from "../../moltenterm-shell/browser/bookmark-popover-model";
import "../../moltenterm-shell/browser/bookmarks.css";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import { emptyDefaults, WorkflowMorphDesign } from "../../moltenterm-shell/learning/learning-model";
import { MenuHost } from "../../moltenterm-shell/menu/menu-host";
import type { PipelineReleaseStep } from "../../moltenterm-shell/mission/mission-model";
import type { SetupDraft, SetupOptions } from "../../moltenterm-shell/mission/release-setup-model";
import { PlainFlowScreen } from "../../moltenterm-shell/mission/release-setup-plain";
import type { SetupSurvey } from "../../moltenterm-shell/mission/release-setup-stepper";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import type { DesignActions } from "../../moltenterm-shell/morph-design/morph-design-actions";
import { MorphDesign, MorphSteps } from "../../moltenterm-shell/morph-design/morph-design-model";
import { StepBlock } from "../../moltenterm-shell/morph-design/morph-design-steps";
import { ProjectSheet } from "../../moltenterm-shell/project-sheet";
import type { SettingsSectionId } from "../../moltenterm-shell/settings/settings-catalog";
import {
    SettingsScreen,
    SettingsSectionPage,
    useSettingsPageData,
} from "../../moltenterm-shell/settings/settings-screen";
import "../../moltenterm-shell/suite/button.css";
import { WorkspaceEditSheet } from "../../moltenterm-shell/workspace-edit-sheet";
import { type AccountsScenario, installAgentAccountsMock } from "../mock/agent-accounts-mock";
import { seedSignIn, SignInStage, signInStateOf } from "../mock/agent-signin-mock";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Surface = query.get("surface") ?? "settings";
const Section = (query.get("section") ?? "general") as SettingsSectionId;
// &accounts=none|single|multi|signing answers the agent accounts (#2688) with invented ones: the AI accounts block of the
// Agents page, and of the workspace sheet once an agent has two accounts. Without it nothing answers, as before.
if (query.get("accounts")) {
    installAgentAccountsMock(query.get("accounts") as AccountsScenario);
}
// &signin=opening|page|code|codepage|prompt|failed|confirm (&form=dialog) draws the sign-in sheet of an AI account over the
// Agents page (#2904), with a stand-in for its terminal and its browser.
const SignInState = signInStateOf(query.get("signin") ?? "");
const SignInForm = query.get("form") === "dialog" ? "dialog" : "docked";
if (SignInState != null) {
    seedSignIn(SignInState, SignInForm);
}

function seedObjects() {
    mockObjectForPreview<Client>(`client:${PreviewClientId}`, {
        otype: "client",
        oid: PreviewClientId,
        version: 1,
        windowids: [PreviewWindowId],
        meta: {
            "molten:contexts": [{ id: "studio", name: "Studio", description: "", emblem: "code-xml", shape: "arrow" }],
        } as MetaType,
    } as Client);
    mockObjectForPreview<WaveWindow>(`window:${PreviewWindowId}`, {
        otype: "window",
        oid: PreviewWindowId,
        version: 1,
        workspaceid: PreviewWorkspaceId,
        pos: { x: 0, y: 0 },
        winsize: { width: 1280, height: 900 },
        lastfocusts: 0,
        meta: {},
    });
    mockObjectForPreview<Workspace>(`workspace:${PreviewWorkspaceId}`, {
        otype: "workspace",
        oid: PreviewWorkspaceId,
        version: 1,
        name: "Example",
        icon: "fire",
        color: "#c9d65a",
        tabids: [PreviewTabId],
        activetabid: PreviewTabId,
        meta: { "molten:context": "studio" } as MetaType,
    });
}

seedObjects();

function SettingsReveal() {
    const data = useSettingsPageData();
    const first = data.catalog.find((e) => (e as { section?: string }).section === Section)?.key;
    return (
        <SettingsSectionPage
            section={Section}
            data={data}
            rowId={(key) => `reveal-${key}`}
            highlight={first}
            files={[]}
            onOpenFile={() => {}}
        />
    );
}

const HookOffer: AgentHookOffer = {
    blockid: "preview-block",
    agent: "claude",
    agentname: "Claude Code",
    show: true,
    file: "~/.claude/settings.json",
    snippet: '{\n  "hooks": {}\n}',
    status: "drift",
    action: "update",
    canapply: true,
    unqualified: true,
    configdigest: "preview-digest",
    changes: [
        { kind: "changed", event: "Stop", field: "timeout", installed: "5", available: "10" },
        { kind: "added", event: "SubagentStop", field: "command" },
    ],
};

function TrustSurface() {
    useMemo(() => {
        void MoltenTrustModel.getInstance().ask(
            {
                id: "client-hours",
                name: "Client hours",
                version: "1.0.0",
                description: "Counts the hours spent for each client.",
                capabilities: [],
                path: "/example/mods/client-hours",
                claudeCodePart: { folder: "agents/claude-code", targetVersion: "2.1.0" },
            },
            24 * 60 * 60 * 1000
        );
    }, []);
    return <MoltenTrustDialog />;
}

function MorphSurface() {
    const design: MorphDesign = {
        mod: "branch-box",
        name: "Branch box",
        dir: "/example/app",
        current: "questions",
        steps: MorphSteps.map((id, i) => ({ id, state: i === 0 ? ("done" as const) : ("todo" as const), by: "agent" })),
        questions: [
            {
                key: "audience",
                step: "questions",
                text: "Who will use it?",
                kind: "choice",
                choices: [{ label: "Just me" }, { label: "My team", detail: "Shared in the project" }],
                recommended: "Just me",
            },
        ],
        draft: { state: "none", commands: [], boxes: [] },
        updated: 1,
    } as MorphDesign;
    return (
        <div className="df-tile-room flex w-[720px] flex-col">
            {MorphSteps.slice(0, 3).map((id) => (
                <StepBlock
                    key={id}
                    id={id}
                    design={design}
                    defaults={emptyDefaults(WorkflowMorphDesign)}
                    actions={{} as DesignActions}
                    busy={new Set<string>()}
                    run={() => {}}
                    focusTerminal={() => {}}
                />
            ))}
        </div>
    );
}

const ReleaseSteps = {
    rc: [
        {
            id: "prepare",
            title: "Bump the version on rc-X.Y.Z, made from develop",
            phase: "prepare",
            run: "molten release prepare {tag} --pr",
        },
        { id: "tag", title: "Tag the candidate", phase: "cut", run: "molten release tag {tag} --rc-branch" },
    ],
    public: [
        {
            id: "prepare",
            title: "Bump the version on rc-X.Y.Z, made from develop",
            phase: "prepare",
            run: "molten release prepare {tag} --pr",
        },
        {
            id: "open-pr",
            title: "Open the release pull request to master",
            phase: "cut",
            run: "molten release open-pr {tag}",
        },
        { id: "tag", title: "Tag the merge commit", phase: "cut", run: "molten release tag {tag}" },
        {
            id: "sync-back",
            title: "Merge master back into develop",
            phase: "back",
            run: "molten release sync-back {tag} --merge",
        },
    ],
} as { rc: PipelineReleaseStep[]; public: PipelineReleaseStep[] };

const ReleaseOptions: SetupOptions = {
    kind: "on-premise",
    channels: ["rc", "public"],
    branchmodel: "rcpr",
    merge: "merge",
    tagprefix: "v",
    rcformat: "numeric",
    changelogs: ["docs/changelog.md"],
    ciworkflows: [],
    dispatch: [],
    notes: false,
    notespath: "releases/{tag}.md",
    syncback: true,
    milestone: true,
    manual: [],
    environments: [],
    reconcile: true,
    labels: [],
};

const ReleaseSurvey: SetupSurvey = {
    apptype: "cli",
    apptypeevidence: [],
    kind: "on-premise",
    tags: { read: true, prefix: "v", count: 4, last: "v1.0.0", pre: 1, lastpublic: "v1.0.0", lastmerge: true },
    releases: { ongithub: true, read: true, count: 1, last: "v1.0.0" },
    publish: [],
    changelogs: [],
    pipeline: "complete",
    missing: [],
    ships: true,
    recommended: "analyse",
    base: "h",
} as SetupSurvey;

const ReleaseDraft = {
    provider: "moltenterm",
    warnings: [],
    facts: {
        name: "Example",
        haspipeline: true,
        missing: [],
        branches: { trunk: "develop", release: "master" },
        rcbranchpattern: "rc-{version}",
        tagprefix: "v",
        versionsdeclared: true,
        versionsource: { code: "versionsDeclared" },
        notesdeclared: false,
        notespath: "releases/{tag}.md",
        notesfound: false,
        changelogs: [{ path: "docs/changelog.md", lang: "en" }],
        workflows: [
            { file: "test.yml", push: true, pullrequest: true, dispatch: false, role: "ci" },
            { file: "publish.yml", push: true, dispatch: false, role: "publish", ships: ["npm"] },
        ],
        targets: [],
        ongithub: true,
        kind: "on-premise",
        kindevidence: [],
        saasfoundry: true,
        ticketbranches: true,
        releaseworktree: "../example-release",
        currentversion: "1.0.0",
        labels: [],
    },
    defaults: ReleaseOptions,
    options: ReleaseOptions,
    rcformats: [],
    branchmodels: [],
    merges: [],
    deploytargets: [],
    tagworkflows: { rc: [], public: [{ file: "publish.yml", environments: [] }] },
    tagci: { rc: ["test.yml"], public: ["test.yml"] },
    proposal: { sources: {} },
    current: JSON.stringify({ schema: 1, name: "Example", versions: { tagprefix: "v" }, release: ReleaseSteps }),
    base: "h",
    proposed: "",
    errors: [],
    validatewarnings: [],
    pr: null,
} as unknown as SetupDraft;

function BookmarkSurface() {
    const [anchor, setAnchor] = useState<HTMLSpanElement>(null);
    const initial = {
        id: "preview-bookmark",
        url: "https://example.com/recipes",
        title: "Example: recipe page",
        description: "",
        places: [{ level: "workspace", id: PreviewWorkspaceId, folder: "" }],
    };
    const [request, setRequest] = useState<PopoverRequest>(
        query.get("view") === "elsewhere"
            ? { kind: "elsewhere", id: initial.id }
            : ({ kind: "bookmark", id: initial.id, fresh: true, initial } as PopoverRequest)
    );
    useEffect(() => {
        const meta = { "molten:bookmarks": { records: [initial], folders: {} } } as unknown as MetaType;
        mockObjectForPreview<Client>(`client:${PreviewClientId}`, {
            otype: "client",
            oid: PreviewClientId,
            version: 2,
            windowids: [PreviewWindowId],
            meta,
        } as Client);
    }, []);
    return (
        <div className="p-6">
            <span ref={setAnchor} className="inline-block h-6 w-6" />
            {anchor ? (
                <BookmarkPopover
                    anchor={anchor}
                    tabId={PreviewTabId}
                    request={request}
                    setRequest={setRequest}
                    onClose={() => {}}
                />
            ) : null}
        </div>
    );
}

export function BlockSurfacesPreview() {
    switch (Surface) {
        case "settings-reveal":
            return (
                <div className="h-[880px] w-full overflow-auto bg-surface-1">
                    <SettingsReveal />
                </div>
            );
        case "hooks":
            return <AgentHookOfferDialog blockId="preview-block" offer={HookOffer} onClose={() => {}} />;
        case "trust":
            return <TrustSurface />;
        case "morph":
            return (
                <div className="bg-surface-1 p-6">
                    <MorphSurface />
                </div>
            );
        case "release":
            return (
                <div className="df-tile-room w-[860px] py-6">
                    <PlainFlowScreen
                        survey={ReleaseSurvey}
                        draft={ReleaseDraft}
                        projectName="Example"
                        onDescribe={() => {}}
                        onAdjust={() => {}}
                        onConfirm={() => {}}
                        canConfirm
                    />
                </div>
            );
        case "workspace":
            return <WorkspaceEditSheet workspaceId={PreviewWorkspaceId} closable onClose={() => {}} />;
        case "project-sheet":
            return <ProjectSheet workspaceId={PreviewWorkspaceId} onBack={() => {}} onClose={() => {}} />;
        case "bookmark":
            return <BookmarkSurface />;
        default: {
            const screen = (
                <div className="h-[880px] w-full">
                    <MenuHost />
                    <SettingsScreen
                        blockId="preview-blocks"
                        files={[]}
                        onOpenFile={() => {}}
                        initialSection={Section}
                    />
                </div>
            );
            return SignInState == null ? screen : <SignInStage form={SignInForm}>{screen}</SignInStage>;
        }
    }
}
