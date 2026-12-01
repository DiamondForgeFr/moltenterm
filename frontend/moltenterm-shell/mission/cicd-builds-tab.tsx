// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Builds and releases tab of the CI/CD panel (#2699, epic #2693) over what the panel reads: this computer's runs and the
// snapshot's git and GitHub, which the tag registry is made of. It gives the tab the log a build reads and the commands that
// open what a build delivered or a page on GitHub. The tab itself is cicd-builds.tsx: it draws from props, so the preview
// server and the tests draw it without wavesrv.

import { getApi } from "@/app/store/global";
import { fireAndForget } from "@/util/util";
import { useMemo } from "react";
import { openWebLink } from "../open-web-link";
import { BuildsEnv, BuildsEnvProvider, BuildsView } from "./cicd-builds";
import { usePanelClock } from "./cicd-clock";
import { githubStateMessage, type MissionSnapshot, type RunRecord } from "./mission-model";
import { useRunLog } from "./runs-view";
import { tagRegistry } from "./tag-registry";

export type CicdBuildsTabProps = {
    snapshot: MissionSnapshot;
    // This computer's runs, which the panel already follows: the builds are among them.
    runs: RunRecord[];
};

export function CicdBuildsTab({ snapshot, runs }: CicdBuildsTabProps) {
    const git = snapshot?.git;
    const github = snapshot?.github;
    const registry = useMemo(() => tagRegistry(git, github, runs), [git, github, runs]);
    const pipeline = snapshot?.pipeline;
    const declared = pipeline?.valid ? (pipeline.pipeline?.builds ?? []).length > 0 : false;
    const now = usePanelClock(
        runs.some((run) => run.kind === "build" && run.state === "running"),
        "cicd-builds"
    );
    const env = useMemo<BuildsEnv>(
        () => ({
            useLog: (run) => useRunLog(run),
            openPath: (path) => getApi().openNativePath(path),
            openLink: (url) => fireAndForget(() => openWebLink(url)),
        }),
        []
    );
    return (
        <BuildsEnvProvider value={env}>
            <BuildsView
                runs={runs}
                declared={declared}
                now={now}
                rows={registry}
                repoUrl={github?.url || git?.remoteurl}
                githubNote={githubStateMessage(github) ?? ""}
                githubOk={github?.state === "ok"}
            />
        </BuildsEnvProvider>
    );
}
