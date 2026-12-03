// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What both Mission Control panels share (FR-MC-002): they follow the active workspace's project (FR-MC-001), show the
// action that fixes a missing piece (link a project, create the pipeline), and frame the collector's snapshot with
// its age and a refresh button.

import { atoms, createBlock } from "@/app/store/global";
import { useTabModelMaybe } from "@/app/store/tab-model";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useFeatureMatrix } from "../agent-info/agent-features-model";
import { PipelineGuideName } from "../agent-info/guide-names";
import { DialogFrame } from "../dialog-frame";
import { EmptyState, EmptyStateDetails } from "../empty-state";
import { t, useT } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { useFolderRepositories } from "../project-repository";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { PanelToolbar } from "../suite/panel-toolbar";
import { DominoLoader } from "../suite/suite";
import { useCopiedFlash } from "../suite/use-copied-flash";
import { whileShown } from "../tab-activity";
import { ago } from "../time-format";
import { everyInPanel, usePanelBlockId } from "../view360/offcarpet-model";
import { openProjectSheet } from "../workspace-edit";
import { pathBaseName, readWorkspaceProject, repositoryLabel } from "../workspace-project";
import { chooseMoltentermPath, linkWorkspaceProject, ProjectFacts, readProjectFacts } from "../workspace-project-store";
import { trunkRead } from "./branch-source";
import { FolderEntry, gitProblem, sortFolderEntries } from "./git-problem";
import { missionGitInit, useMissionSnapshot } from "./mission-client";
import { MissionSnapshot, pipelineInvocations, PipelineReport, pipelineStage } from "./mission-model";
import { useMissionScope } from "./mission-scope";
import { GitPanel, GitPanelNameKey, useNotRepoCarrier } from "./not-repo-carrier";

export type ActiveProject = { workspace: Workspace; dir: string; facts: ProjectFacts };

// With a folder, that project of the workspace (Pilotage's project filter, FR-SHELL-087) instead of the current one.
// The dir is the project's repository, which the Git features read: its folder only when it has no repository inside.
export function useActiveProject(projectDir?: string): ActiveProject {
    const workspace = useAtomValue(atoms.workspace);
    const dir = projectDir ?? readWorkspaceProject(workspace).repo;
    const { value: facts, setValue: setFacts } = useMissionScope<ProjectFacts>(dir, null);
    useEffect(() => {
        setFacts(null);
        if (dir === "") {
            return;
        }
        let cancelled = false;
        fireAndForget(async () => {
            const next = await readProjectFacts(dir);
            if (!cancelled) {
                setFacts(next);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [dir, setFacts]);
    return { workspace, dir, facts };
}

function linkProject(workspace: Workspace) {
    fireAndForget(async () => {
        const folder = await chooseMoltentermPath({ kind: "folder", title: t("mc.frame.linkProjectTitle") });
        if (folder) {
            await linkWorkspaceProject(workspace, folder);
        }
    });
}

export function CopyButton({ text, label }: { text: string; label: string }) {
    const t = useT();
    const [copied, flashCopied] = useCopiedFlash();
    const copy = () =>
        fireAndForget(async () => {
            await navigator.clipboard.writeText(text);
            flashCopied();
        });
    return (
        <MoltenButton variant="secondary" type="button" onClick={copy} className="px-2 py-1">
            <i className={cn("fa fa-solid mr-1.5", copied ? "fa-check" : "fa-copy")} />
            {copied ? t("mc.frame.copied") : label}
        </MoltenButton>
    );
}

function openProjectTerminal(dir: string) {
    fireAndForget(() => createBlock({ meta: { view: "term", controller: "shell", "cmd:cwd": dir } }));
}

// A project without a valid pipeline still shows its history; the banner says how the user's agent connects it.
// A valid one holding fields written for a newer MoltenTerm (#2370) names them in the same box, and hides nothing else:
// no agent can fix them, only a newer build.
export function PipelineBanner({ dir, report }: { dir: string; report: PipelineReport }) {
    const t = useT();
    const matrix = useFeatureMatrix();
    const stage = pipelineStage(report);
    const newer = stage === "valid" && report.unknown?.length > 0 ? report.unknown : null;
    if (stage === "loading" || (stage === "valid" && !newer)) {
        return null;
    }
    const invalid = stage === "invalid" || newer != null;
    const problems = newer ?? report.errors;
    return (
        <Callout tone={invalid ? "warning" : "info"} plain>
            <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1 text-12">
                    <div className="font-semibold text-primary">
                        {invalid ? t("mc.frame.pipelineProblems") : t("mc.frame.connectPipeline")}
                    </div>
                    {newer ? <div className="mt-0.5 text-secondary">{t("mc.frame.newerFields")}</div> : null}
                    {invalid ? (
                        <ul className="mt-1 flex flex-col gap-0.5 font-mono text-11 text-secondary">
                            {problems.slice(0, 5).map((e) => (
                                <li key={e}>• {e}</li>
                            ))}
                            {problems.length > 5 ? (
                                <li>… {t("mc.releaseMenu.andMore", { count: problems.length - 5 })}</li>
                            ) : null}
                        </ul>
                    ) : (
                        <div className="mt-0.5 text-secondary">{t("mc.frame.connectBody")}</div>
                    )}
                    {newer ? null : (
                        <>
                            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-11 text-muted">
                                {pipelineInvocations(matrix).map((i) => (
                                    <span key={i.invocation}>
                                        {i.agent}: <code className="text-secondary">{i.invocation}</code>
                                    </span>
                                ))}
                            </div>
                            <div className="mt-1 text-11 text-muted">
                                {t("mc.frame.notFoundBefore")} <code>molten agent install &lt;agent&gt;</code>{" "}
                                {t("mc.frame.notFoundAfter")}
                                {invalid ? " " + t("mc.frame.checkAgain") : ""}
                            </div>
                        </>
                    )}
                </div>
                {newer ? null : (
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                        <CopyButton
                            text={`/${PipelineGuideName}`}
                            label={t("mc.frame.copyCommand", { command: `/${PipelineGuideName}` })}
                        />
                        <MoltenButton
                            variant="secondary"
                            type="button"
                            onClick={() => openProjectTerminal(dir)}
                            className="px-2 py-1"
                        >
                            <i className="fa fa-solid fa-terminal mr-1.5" />
                            {t("mc.frame.openTerminal")}
                        </MoltenButton>
                    </div>
                )}
            </div>
        </Callout>
    );
}

export function MissionHeader({
    project,
    snapshot,
    onRefresh,
    children,
    trailing,
    oneLine,
}: {
    project: ActiveProject;
    snapshot: MissionSnapshot;
    onRefresh: () => void;
    children?: React.ReactNode;
    // After the refresh button: a calm control of the panel that does not take room from the others (#2332).
    trailing?: React.ReactNode;
    // The header never wraps (#2696): the project and its branch truncate, and under 48 rem of the panel's own width the
    // update time folds into the refresh button's tip. A panel whose controls shrink with the width (compact tabs) asks it.
    oneLine?: boolean;
}) {
    const t = useT();
    const [now, setNow] = useState(Date.now());
    const panelId = usePanelBlockId();
    useEffect(() => {
        return everyInPanel(panelId, whileShown(30000), () => setNow(Date.now()), "clock");
    }, [panelId]);
    const name = project.facts?.name ?? pathBaseName(project.dir);
    const at = Math.max(snapshot?.gitat ?? 0, snapshot?.githubat ?? 0);
    const read = trunkRead(snapshot?.git);
    const updated = snapshot?.refreshing
        ? t("mc.frame.refreshing")
        : t("mc.frame.updated", { when: ago(at, now, "compact") || t("time.never") });
    return (
        <PanelToolbar
            layout={oneLine ? "line" : "wrap"}
            density="roomy"
            className={oneLine ? "min-w-0 flex-nowrap gap-2" : undefined}
        >
            <div className="flex min-w-0 items-baseline gap-2">
                <span className="truncate text-12 text-secondary" data-tip={read?.title ?? project.dir}>
                    {name}
                    {read ? ` · ${read.trunk}` : ""}
                </span>
                {read?.from ? (
                    <span className="shrink-0 text-11 text-muted" data-testid="mission-trunk-from">
                        {read.from}
                    </span>
                ) : null}
            </div>
            {/* On one line the group takes the room the project's name leaves it: a compact control in it is measured
                against the part of that room it gets (suite-language.md, "SegmentedControl compact"). */}
            <div className={cn("flex items-center gap-2", oneLine ? "min-w-0 flex-1 justify-end" : "ml-auto")}>
                {children}
                <span className={cn("text-11 text-muted", oneLine && "hidden whitespace-nowrap @min-[48rem]:inline")}>
                    {updated}
                </span>
                <MoltenButton
                    variant="icon"
                    type="button"
                    aria-label={t("mc.frame.refresh")}
                    data-tip={oneLine ? `${t("mc.frame.refreshTitle")} · ${updated}` : t("mc.frame.refreshTitle")}
                    onClick={onRefresh}
                >
                    {snapshot?.refreshing ? (
                        <DominoLoader className="mt-dominos-icon" />
                    ) : (
                        <i className="fa fa-solid fa-rotate text-11" />
                    )}
                </MoltenButton>
                {trailing}
            </div>
        </PanelToolbar>
    );
}

// The hint of the state shown in a folder that does not use git (FR-SHELL-053-AC2), for a panel that says in its own
// terms why it needs git (FR-REV-001 AC15); without it the generic hint. The action and its confirmation are the same
// in every panel (#1671).
export type NotRepoText = {
    hint: string;
};

// Renders the panel once a project is linked and readable; otherwise the state that explains why, with its fix.
// gitPanel says which git panel this is, so a view holding several on a folder without git keeps one call to action.
export function MissionFrame({
    title,
    projectDir,
    gitPanel,
    notRepoText,
    children,
}: {
    title: string;
    projectDir?: string;
    gitPanel?: GitPanel;
    notRepoText?: NotRepoText;
    children: (props: { project: ActiveProject; snapshot: MissionSnapshot; refresh: () => void }) => React.ReactNode;
}) {
    const t = useT();
    const project = useActiveProject(projectDir);
    const { snapshot, error, refresh } = useMissionSnapshot(project.dir);
    if (project.workspace == null) {
        return null;
    }
    if (project.dir === "") {
        return (
            <EmptyState
                icon="link"
                title={t("mc.frame.linkTitle")}
                hint={t("mc.frame.linkHint", { title })}
                primary={{ label: t("mc.frame.linkButton"), onClick: () => linkProject(project.workspace) }}
            />
        );
    }
    if (snapshot?.missing || project.facts?.exists === false) {
        return (
            <EmptyState
                icon="folder-open"
                title={t("mc.frame.goneTitle")}
                hint={t("mc.frame.goneHint", { dir: project.dir })}
                primary={{ label: t("mc.frame.linkButton"), onClick: () => linkProject(project.workspace) }}
            />
        );
    }
    if (error && snapshot == null) {
        return (
            <EmptyState
                icon="triangle-exclamation"
                title={t("mc.frame.errorTitle")}
                hint={t("mc.frame.errorHint")}
                primary={{ label: t("mc.frame.tryAgain"), onClick: refresh }}
                details={error}
            />
        );
    }
    if (snapshot?.giterror && snapshot.git == null) {
        return (
            <GitProblemState
                key={JSON.stringify([project.workspace.oid, project.dir])}
                project={project}
                gitError={snapshot.giterror}
                refresh={refresh}
                gitPanel={gitPanel}
                notRepoText={notRepoText}
            />
        );
    }
    return (
        <div
            key={JSON.stringify([project.workspace.oid, project.dir])}
            className="@container flex h-full w-full flex-col overflow-hidden tabular-nums"
        >
            {children({ project, snapshot, refresh })}
        </div>
    );
}

const FolderGlanceMax = 12;

// The reduced project view of a folder without git history: what is in it, so the user recognises the folder.
function FolderGlance({ dir }: { dir: string }) {
    const t = useT();
    const [entries, setEntries] = useState<FolderEntry[]>(null);
    useEffect(() => {
        setEntries(null);
        let cancelled = false;
        fireAndForget(async () => {
            let list: FolderEntry[] = [];
            try {
                const infos = await RpcApi.FileListCommand(TabRpcClient, { path: dir });
                list = (infos ?? []).map((info) => ({ name: info.name, isDir: !!info.isdir }));
            } catch {
                list = [];
            }
            if (!cancelled) {
                setEntries(sortFolderEntries(list));
            }
        });
        return () => {
            cancelled = true;
        };
    }, [dir]);
    const shown = (entries ?? []).slice(0, FolderGlanceMax);
    const more = (entries?.length ?? 0) - shown.length;
    return (
        <div
            className="mt-4 w-full rounded-6 border border-line bg-surface-2 p-3 text-left"
            data-testid="mission-folder-glance"
        >
            <div className="flex min-w-0 items-center gap-2">
                <i className="fa fa-solid fa-folder text-icon-14 text-muted" aria-hidden />
                <span className="truncate text-12 font-medium text-primary">{pathBaseName(dir)}</span>
            </div>
            <div className="mt-0.5 truncate font-mono text-11 text-muted" data-tip={dir}>
                {dir}
            </div>
            {entries == null ? null : entries.length === 0 ? (
                <div className="mt-2 text-12 text-muted">{t("mc.frame.folderEmpty")}</div>
            ) : (
                <ul className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1" aria-label={t("mc.frame.filesInFolder")}>
                    {shown.map((e) => (
                        <li key={e.name} className="flex min-w-0 items-center gap-1.5 text-12 text-secondary">
                            <i
                                className={cn(
                                    "fa fa-solid fa-fw text-11 text-muted",
                                    e.isDir ? "fa-folder" : "fa-file"
                                )}
                                aria-hidden
                            />
                            <span className="truncate" data-tip={e.name}>
                                {e.name}
                            </span>
                        </li>
                    ))}
                    {more > 0 ? (
                        <li className="text-12 text-muted">{t("mc.releaseMenu.andMore", { count: more })}</li>
                    ) : null}
                </ul>
            )}
        </div>
    );
}

function GitInitDialog({ dir, onCancel, onDone }: { dir: string; onCancel: () => void; onDone: () => void }) {
    const t = useT();
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>(null);
    const cancelRef = useRef<HTMLButtonElement>(null);
    // After the frame: the pane the click came from takes the focus back on mouseup, which would leave the dialog
    // without it.
    useEffect(() => {
        const timer = setTimeout(() => cancelRef.current?.focus(), 0);
        return () => clearTimeout(timer);
    }, []);
    const confirm = () =>
        fireAndForget(async () => {
            setBusy(true);
            setError(null);
            try {
                await missionGitInit(dir);
                onDone();
            } catch (e) {
                setError(serverErrorText(e));
                setBusy(false);
            }
        });
    return (
        <DialogFrame
            role="molten-git-init"
            onEscape={busy ? undefined : onCancel}
            title={t("mc.frame.gitInitTitle", { name: pathBaseName(dir) })}
            subtitle={dir}
            trapFocus
            buttons={
                <>
                    <MoltenButton
                        ref={cancelRef}
                        variant="secondary"
                        type="button"
                        className="h-row py-0"
                        onClick={onCancel}
                        disabled={busy}
                    >
                        {t("mc.frame.notNow")}
                    </MoltenButton>
                    <MoltenButton
                        variant="primary"
                        type="button"
                        className="inline-flex h-row items-center py-0 font-medium"
                        onClick={confirm}
                        disabled={busy}
                        aria-busy={busy}
                        data-testid="mission-git-init-confirm"
                    >
                        {busy ? <DominoLoader className="mr-1.5" /> : null}
                        {busy ? t("mc.frame.initializing") : t("mc.frame.initGit")}
                    </MoltenButton>
                </>
            }
        >
            <p className="text-12 leading-[18px] text-secondary">{t("mc.frame.gitInitBody")}</p>
            {error ? (
                <>
                    <p className="text-12 text-danger" role="alert">
                        {t("mc.frame.gitInitFailed")}
                    </p>
                    <EmptyStateDetails text={error} />
                </>
            ) : null}
        </DialogFrame>
    );
}

// A linked folder whose history git cannot read (FR-SHELL-053-AC2): the plain reason and its fix, git's own output
// only under Details.
export function GitProblemState({
    project,
    gitError,
    refresh,
    gitPanel,
    notRepoText,
}: {
    project: ActiveProject;
    gitError: string;
    refresh: () => void;
    gitPanel?: GitPanel;
    notRepoText?: NotRepoText;
}) {
    const t = useT();
    const [confirming, setConfirming] = useState(false);
    const [initialized, setInitialized] = useState(false);
    const tabId = useTabModelMaybe()?.tabId;
    const blockId = usePanelBlockId();
    const problem = gitProblem(gitError);
    const carrier = useNotRepoCarrier(tabId, project.dir, blockId, problem === "notrepo" ? gitPanel : null);
    const inside = useFolderRepositories(problem === "notrepo" ? project.dir : "");
    useEffect(() => {
        setInitialized(false);
    }, [gitError]);
    if (problem === "notrepo" && carrier != null) {
        return (
            <EmptyState
                icon="code-branch"
                title={t("mc.frame.notRepoTitle")}
                hint={t("mc.frame.notRepoElsewhere", { panel: t(GitPanelNameKey[carrier]) })}
                testId="mission-not-git-pointer"
            />
        );
    }
    if (problem === "notrepo" && inside.repos?.length > 0 && !inside.self) {
        // A folder that holds repositories is the project's context (#1777): its code repository is the next step, not
        // a git init in the folder.
        return (
            <EmptyState
                icon="code-branch"
                title={t("mc.frame.notRepoTitle")}
                hint={t("projectRepo.found", {
                    repos: inside.repos.map((repo) => repositoryLabel(project.dir, repo)).join(", "),
                })}
                primary={{
                    label: t("projectSheet.open"),
                    onClick: () => openProjectSheet(undefined, undefined, project.workspace?.oid),
                    testId: "mission-choose-repo",
                }}
                secondary={{
                    label: t("mc.frame.chooseFolder"),
                    onClick: () => linkProject(project.workspace),
                    testId: "mission-choose-folder",
                }}
                testId="mission-not-git-repos"
            >
                <FolderGlance dir={project.dir} />
            </EmptyState>
        );
    }
    if (problem === "notrepo") {
        // A step not taken yet, not a failure: git's output stays out of it.
        return (
            <>
                <EmptyState
                    icon="code-branch"
                    title={t("mc.frame.notRepoTitle")}
                    hint={notRepoText?.hint ?? t("mc.frame.notRepoHint")}
                    primary={{
                        label: t("mc.frame.initGitHere"),
                        busy: initialized,
                        busyLabel: t("mc.frame.readingHistory"),
                        onClick: () => setConfirming(true),
                        testId: "mission-git-init",
                    }}
                    secondary={{
                        label: t("mc.frame.chooseFolder"),
                        onClick: () => linkProject(project.workspace),
                        testId: "mission-choose-folder",
                    }}
                    testId="mission-not-git"
                >
                    <FolderGlance dir={project.dir} />
                </EmptyState>
                {confirming ? (
                    <GitInitDialog
                        dir={project.dir}
                        onCancel={() => setConfirming(false)}
                        onDone={() => {
                            setConfirming(false);
                            setInitialized(true);
                            refresh();
                        }}
                    />
                ) : null}
            </>
        );
    }
    if (problem === "nogit") {
        return (
            <EmptyState
                icon="code-branch"
                title={t("mc.frame.noGitTitle")}
                hint={t("mc.frame.noGitHint")}
                primary={{ label: t("mc.frame.tryAgain"), onClick: refresh }}
                details={gitError}
            />
        );
    }
    return (
        <EmptyState
            icon="code-branch"
            title={t("mc.frame.gitErrorTitle")}
            hint={t("mc.frame.gitErrorHint")}
            primary={{ label: t("mc.frame.tryAgain"), onClick: refresh }}
            secondary={{ label: t("mc.frame.chooseFolder"), onClick: () => linkProject(project.workspace) }}
            details={gitError}
        />
    );
}
