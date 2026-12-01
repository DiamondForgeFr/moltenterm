// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The History tab of the CI/CD panel (#2699, epic #2693) over what the panel reads: the local CI's runs, this computer's other
// runs, the runs of the snapshot's GitHub read, the trunk and release branches' CI and the scheduled workflows. It gives the
// tab the commands a row can start (the local CI again, with the trust rule; a GitHub run again; a page on GitHub) and the
// log it reads. The tab itself is cicd-history.tsx: it draws from props, so the preview server and the tests draw it without
// wavesrv.

import { fireAndForget } from "@/util/util";
import { useCallback, useMemo, useState } from "react";
import { serverErrorText } from "../i18n/server-text";
import { openMoltentermView } from "../open-view";
import { openWebLink } from "../open-web-link";
import { usePanelOrigin } from "../panel-cta";
import { githubBase } from "../project/next-station-model";
import { MoltentermProjectView } from "../project/project-model";
import { Callout } from "../suite/labels";
import { pathBaseName } from "../workspace-project";
import { useBranchCi } from "./branch-ci";
import { usePanelClock } from "./cicd-clock";
import { HistoryEnv, HistoryEnvProvider, HistoryView } from "./cicd-history";
import { ciPipelineFact, historyRuns, scheduledLines } from "./cicd-history-model";
import { useCicdRunLog } from "./cicd-live-log";
import { cicdIsGoing } from "./cicd-live-model";
import type { HistoryFilter, HistorySection } from "./cicd-tabs";
import { ciRun, githubRunRerun, missionTrust, useCiState } from "./mission-client";
import type { ActiveProject } from "./mission-frame";
import { githubStateMessage, type MissionSnapshot, type RunRecord, type UntrustedInfo } from "./mission-model";
import { TrustPrompt } from "./runs-view";

const MinuteMs = 60000;

export type CicdHistoryTabProps = {
    project: ActiveProject;
    snapshot: MissionSnapshot;
    // This computer's runs (builds, release and adapter steps, syncs), which the panel already follows.
    runs: RunRecord[];
    filter: HistoryFilter;
    onFilter: (filter: HistoryFilter) => void;
    // The part of the tab a caller opened it for.
    focus?: { section: HistorySection; at: number };
    // Reads the snapshot again (a GitHub run was started again).
    refresh: () => void;
};

export function CicdHistoryTab({
    project,
    snapshot,
    runs: missionRuns,
    filter,
    onFilter,
    focus,
    refresh,
}: CicdHistoryTabProps) {
    const dir = project.dir;
    const projectName = project.facts?.name ?? pathBaseName(dir);
    const origin = usePanelOrigin();
    const { state: ci } = useCiState(dir);
    const github = snapshot?.github;
    const githubNote = githubStateMessage(github) ?? "";
    const githubUrl = github?.url || githubBase(snapshot?.git?.remoteurl);
    // The branches' CI is GitHub's: it is not read while GitHub cannot be.
    const branches = useBranchCi(githubNote ? "" : dir, String(snapshot?.githubat ?? ""));
    const history = useMemo(
        () => (ci == null ? null : historyRuns(ci, missionRuns, github)),
        [ci, missionRuns, github]
    );
    const now = usePanelClock(
        (history ?? []).some((run) => cicdIsGoing(run)),
        "cicd-history"
    );
    const minute = Math.floor(now / MinuteMs);
    const scheduled = useMemo(() => (github == null ? null : scheduledLines(github, new Date())), [github, minute]);
    const [untrusted, setUntrusted] = useState<{ info: UntrustedInfo; branch: string }>(null);
    const [error, setError] = useState<string>(null);
    // A run the project's commands are not trusted for yet opens the trust prompt, which starts it once they are.
    const launch = useCallback(
        async (branch: string) => {
            const result = await ciRun(dir, branch, false);
            if (result?.untrusted) {
                setUntrusted({ info: result.untrusted, branch });
            }
        },
        [dir]
    );
    const env = useMemo<HistoryEnv>(
        () => ({
            useLog: (run, job) => useCicdRunLog(dir, run, job),
            rerun: async (run) => {
                if (run.source === "ci") {
                    await launch(run.branch);
                    return;
                }
                await githubRunRerun(dir, run.rerun.runid, run.rerun.failed ?? true);
                branches.reload();
                refresh();
            },
            localCiRunning: ci?.running != null,
            open: (url) => fireAndForget(() => openWebLink(url)),
            showRelease: () => fireAndForget(() => openMoltentermView(MoltentermProjectView, origin())),
        }),
        [dir, ci?.running, launch, branches.reload, refresh, origin]
    );
    const trustAndRun = () =>
        fireAndForget(async () => {
            const pending = untrusted;
            setUntrusted(null);
            try {
                await missionTrust(dir, pending.info.hash);
                await launch(pending.branch);
            } catch (e) {
                setError(serverErrorText(e));
            }
        });
    return (
        <>
            {error ? (
                <Callout tone="danger" data-testid="cicd-history-error">
                    {error}
                </Callout>
            ) : null}
            <HistoryEnvProvider value={env}>
                <HistoryView
                    runs={history}
                    filter={filter}
                    onFilter={onFilter}
                    now={now}
                    github={githubUrl}
                    pipelineFact={ciPipelineFact(snapshot?.pipeline)}
                    githubNote={githubNote}
                    trunk={{ answer: branches.answer, error: branches.error }}
                    scheduled={scheduled}
                    focus={focus}
                />
            </HistoryEnvProvider>
            {untrusted != null ? (
                <TrustPrompt
                    projectName={projectName}
                    dir={dir}
                    info={untrusted.info}
                    onTrust={trustAndRun}
                    onCancel={() => setUntrusted(null)}
                />
            ) : null}
        </>
    );
}
