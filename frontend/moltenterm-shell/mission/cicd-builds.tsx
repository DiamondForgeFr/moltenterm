// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Builds and releases tab of the CI/CD panel (#2699, epic #2693, mockup v5): today's CD tab, renamed and drawn from the
// suite's kit. The builds made on this computer, with their logs and what they delivered, and the tag registry: every version
// tag, the versions a milestone plans, the release candidates and the public releases with their notes and the builds made
// from each. Everything is composed from the kit (SectionBlock, the compact RunRow, FactRow, Tag, EmptyLine); nothing here
// draws a mark, a row or a card. The data comes in as props and the commands through BuildsEnv, so the preview server and the
// tests draw it without wavesrv.

import { cn } from "@/util/util";
import { ExternalLink, Flag, FolderOpen, Hammer, MapPin, Package, Play, Tags } from "lucide-react";
import { createContext, useContext, useState } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { EmptyLine } from "../suite/empty-line";
import { FactRow } from "../suite/fact-row";
import { Callout, Tag } from "../suite/labels";
import { BlockRows, SectionBlock, type SuiteIcon } from "../suite/suite";
import { ago, when } from "../time-format";
import { pathParent } from "../workspace-project";
import { historyTimeText, localHistoryRun } from "./cicd-history-model";
import { cicdCompactRow } from "./cicd-live-model";
import { RunMark } from "./cicd-run-mark";
import type { RunRecord } from "./mission-model";
import { RunLogArea, RunRow } from "./run-row";
import type { RegistryKind, RegistryRow } from "./tag-registry";

// What the tab asks of its host: the log of a build (a hook, called while its row is rendered), the system's file manager and
// a page on GitHub.
export type BuildsEnv = {
    useLog: (run: RunRecord) => string;
    openPath: (path: string) => void;
    openLink: (url: string) => void;
};

const BuildsEnvContext = createContext<BuildsEnv>(null);

export const BuildsEnvProvider = BuildsEnvContext.Provider;

function useBuildsEnv(): BuildsEnv {
    return useContext(BuildsEnvContext);
}

const Icon = "size-3.5 shrink-0";

// The builds the tab lists: the ten last.
export const BuildsShown = 10;

const KindIcons: Record<RegistryKind, SuiteIcon> = { planned: MapPin, rc: Flag, public: Package };

function BuildLog({ run }: { run: RunRecord }) {
    return <RunLogArea log={useBuildsEnv().useLog(run)} testId="build-history-log" />;
}

// A build on one line: its state, its name and the commit it was built from, how long it took and when, with what it
// delivered (open it, show it in its folder) and its log.
function BuildRow({ run, now, open: initiallyOpen }: { run: RunRecord; now: number; open?: boolean }) {
    const t = useT();
    const env = useBuildsEnv();
    const [open, setOpen] = useState(initiallyOpen ?? false);
    const history = localHistoryRun(run);
    const line = cicdCompactRow(history, now);
    const delivered = run.artifact && run.state === "success" ? run.artifact : "";
    return (
        <RunRow
            row={line.row}
            now={now}
            density="compact"
            phasesLabel=""
            testId="build-history-row"
            mark={<RunMark state={history.state} />}
            timeText={historyTimeText(history, now, undefined, line.timeText)}
            age={line.age}
            actions={
                <>
                    {delivered ? (
                        <>
                            <MoltenButton
                                variant="icon"
                                type="button"
                                aria-label={t("common.open")}
                                data-tip={delivered}
                                onClick={() => env.openPath(delivered)}
                                data-testid="build-history-open"
                            >
                                <Play className={Icon} aria-hidden />
                            </MoltenButton>
                            <MoltenButton
                                variant="icon"
                                type="button"
                                aria-label={t("mc.builds.showInFolder")}
                                data-tip={t("mc.builds.showInFolder")}
                                onClick={() => env.openPath(pathParent(delivered))}
                                data-testid="build-history-folder"
                            >
                                <FolderOpen className={Icon} aria-hidden />
                            </MoltenButton>
                        </>
                    ) : (
                        // Nothing was delivered: the places stay, so every row's time and age stand in the same columns.
                        <>
                            <span className="w-(--df-btn-icon-md) shrink-0" aria-hidden />
                            <span className="w-(--df-btn-icon-md) shrink-0" aria-hidden />
                        </>
                    )}
                    <MoltenButton
                        variant="ghost"
                        size="sm"
                        type="button"
                        aria-expanded={open}
                        onClick={() => setOpen(!open)}
                        data-testid="build-history-log-toggle"
                    >
                        {t("mc.run.log")}
                    </MoltenButton>
                </>
            }
        >
            {open ? <BuildLog run={run} /> : null}
        </RunRow>
    );
}

export type LocalBuildsBlockProps = {
    // Every run of this computer, newest first: the builds are taken from them.
    runs: RunRecord[];
    // The pipeline declares at least one build.
    declared: boolean;
    now: number;
    // Build run ids whose log is unfolded at first, and tags whose notes are (the preview and the tests).
    unfolded?: readonly string[];
};

export function LocalBuildsBlock({ runs, declared, now, unfolded }: LocalBuildsBlockProps) {
    const t = useT();
    const builds = declared ? (runs ?? []).filter((run) => run.kind === "build").slice(0, BuildsShown) : [];
    return (
        <SectionBlock
            title={t("mc.registry.localBuilds")}
            icon={Hammer}
            description={t("mc.registry.localBuildsHint")}
            data-testid="cicd-builds-local"
        >
            <BlockRows>
                {builds.length === 0 ? (
                    <EmptyLine pad="block" loose data-testid="cicd-builds-empty">
                        {t(declared ? "mc.builds.noLocalBuild" : "mc.registry.noBuildDeclared")}
                    </EmptyLine>
                ) : (
                    builds.map((run) => <BuildRow key={run.id} run={run} now={now} open={unfolded?.includes(run.id)} />)
                )}
            </BlockRows>
        </SectionBlock>
    );
}

// A tag of the registry: its kind, what GitHub says about its release, the builds made from it and the milestone's issues,
// with the notes unfolding under the row and the page of the release or the milestone.
function RegistryItem({
    row,
    repoUrl,
    githubOk,
    notes: initiallyOpen,
}: {
    row: RegistryRow;
    repoUrl: string;
    githubOk: boolean;
    notes?: boolean;
}) {
    const t = useT();
    const env = useBuildsEnv();
    const [notes, setNotes] = useState(initiallyOpen ?? false);
    const KindIcon = KindIcons[row.kind];
    const link =
        row.kind === "planned"
            ? row.milestone?.url
            : repoUrl
              ? `${repoUrl}/releases/tag/${encodeURIComponent(row.tag)}`
              : "";
    const total = (row.milestone?.open ?? 0) + (row.milestone?.closed ?? 0);
    return (
        <div data-testid="registry-row" data-kind={row.kind}>
            <FactRow
                density="compact"
                lead={<KindIcon className={cn(Icon, "text-muted")} aria-hidden />}
                title={<span className={cn("font-mono", row.kind === "planned" && "text-secondary")}>{row.tag}</span>}
                meta={
                    <>
                        <Tag>{t(`mc.registry.kind.${row.kind}`)}</Tag>
                        {row.github?.latest ? <Tag tone="success">{t("mc.registry.latest")}</Tag> : null}
                        {row.github?.draft ? <Tag tone="warning">{t("mc.registry.draft")}</Tag> : null}
                        {row.kind !== "planned" && !row.github && githubOk ? (
                            <Tag>{t("mc.registry.tagOnly")}</Tag>
                        ) : null}
                        {row.builds.map((build) => (
                            <Tag key={build} icon={Hammer} data-tip={t("mc.registry.builtTitle", { build })}>
                                {t("mc.registry.built", { build })}
                            </Tag>
                        ))}
                    </>
                }
                facts={
                    row.milestone
                        ? [
                              {
                                  text:
                                      total === 0
                                          ? t("mc.registry.noIssue")
                                          : t("mc.registry.issuesClosed", { closed: row.milestone.closed, total }),
                                  tip: row.milestone.title,
                              },
                          ]
                        : undefined
                }
                status={
                    row.date ? (
                        <span data-tip={when(row.date)}>
                            {row.kind === "planned" ? t("mc.registry.due", { when: ago(row.date) }) : ago(row.date)}
                        </span>
                    ) : null
                }
                actions={
                    <>
                        {row.notes ? (
                            <MoltenButton
                                variant="ghost"
                                size="sm"
                                type="button"
                                aria-expanded={notes}
                                onClick={() => setNotes(!notes)}
                                data-testid="registry-notes-toggle"
                            >
                                {notes ? t("mc.registry.hideNotes") : t("mc.registry.notes")}
                            </MoltenButton>
                        ) : null}
                        {link ? (
                            <MoltenButton
                                variant="ghost"
                                size="sm"
                                type="button"
                                className="inline-flex items-center gap-1.5"
                                data-tip={
                                    row.kind === "planned"
                                        ? t("mc.registry.openMilestone")
                                        : t("mc.registry.openRelease")
                                }
                                onClick={() => env.openLink(link)}
                                data-testid="registry-open"
                            >
                                <ExternalLink className={Icon} aria-hidden />
                                {t("common.open")}
                            </MoltenButton>
                        ) : null}
                    </>
                }
            />
            {notes && row.notes ? (
                <pre
                    className="mx-4 mb-3 max-h-64 overflow-auto rounded-6 border border-border bg-sink/30 px-2 py-1.5 font-sans text-12 leading-relaxed whitespace-pre-wrap text-secondary"
                    data-testid="registry-notes"
                >
                    {row.notes}
                </pre>
            ) : null}
        </div>
    );
}

export type RegistryBlockProps = {
    // Newest version first, the planned ones before them.
    rows: RegistryRow[];
    // The repository's address, to link a release.
    repoUrl: string;
    // Why GitHub's releases and milestones are not in the registry, in words; empty when they are.
    githubNote: string;
    // GitHub was read: a tag with no release says so.
    githubOk: boolean;
    unfolded?: readonly string[];
};

export function RegistryBlock({ rows, repoUrl, githubNote, githubOk, unfolded }: RegistryBlockProps) {
    const t = useT();
    return (
        <SectionBlock
            title={t("mc.registry.title")}
            icon={Tags}
            description={t("mc.registry.hint")}
            data-testid="cicd-builds-registry"
        >
            {githubNote ? (
                <div className="px-4 pt-1 pb-3">
                    <Callout tone="info" data-testid="cicd-builds-github-note">
                        {githubNote}
                    </Callout>
                </div>
            ) : null}
            <BlockRows>
                {rows.length === 0 ? (
                    <EmptyLine pad="block" loose>
                        {t("mc.registry.noTag")}
                    </EmptyLine>
                ) : (
                    rows.map((row) => (
                        <RegistryItem
                            key={`${row.kind}:${row.tag}`}
                            row={row}
                            repoUrl={repoUrl}
                            githubOk={githubOk}
                            notes={unfolded?.includes(row.tag)}
                        />
                    ))
                )}
            </BlockRows>
        </SectionBlock>
    );
}

export type BuildsViewProps = LocalBuildsBlockProps & RegistryBlockProps;

// The tab: the builds of this computer, then the tag registry.
export function BuildsView({ runs, declared, now, ...registry }: BuildsViewProps) {
    return (
        <div className="flex min-w-0 flex-col gap-6" data-testid="cicd-builds-tab">
            <LocalBuildsBlock runs={runs} declared={declared} now={now} unfolded={registry.unfolded} />
            <RegistryBlock {...registry} />
        </div>
    );
}
