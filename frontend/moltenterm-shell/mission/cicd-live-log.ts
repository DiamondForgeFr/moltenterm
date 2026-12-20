// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The log a run of the CI/CD tab shows when its row is unfolded (#2696): this computer's runs are read from where the last
// read stopped, every second or so while they go; a GitHub run's log is read once it has ended, since gh cannot stream a
// job that still runs. Only an unfolded row asks for it.

import { fireAndForget } from "@/util/util";
import { useEffect, useRef, useState } from "react";
import { whileShown } from "../tab-activity";
import { everyInPanel, usePanelBlockId } from "../view360/offcarpet-model";
import { CiPrepareJob, parseAnsi } from "./ci-model";
import type { CicdRun } from "./cicd-live-client";
import { cicdIsGoing, cicdIsRed } from "./cicd-live-model";
import { ciLog, githubRunLog, missionLog } from "./mission-client";

const CiLogPollMs = 1500;
const RunLogPollMs = 1000;
const MaxLogChars = 512 * 1024;

export type CicdRunLog = {
    text: string;
    // false: no log can be read now (a GitHub job that still runs): the row says when it will be.
    shown: boolean;
    // The job of a local CI run the log is of: its step says where it ran (#2984).
    job?: string;
    // A GitHub run's log, as gh gave it (#2699): only the steps that failed, and cut to its end when it was too long.
    failedonly?: boolean;
    truncated?: boolean;
};

// The job of a local CI run whose log goes beside the steps: the one that runs, else the one that failed, else the last.
export function cicdLogJob(run: CicdRun): string {
    const steps = run.steps ?? [];
    return (
        steps.find((step) => step.status === "running")?.id ??
        steps.find((step) => step.status === "failed")?.id ??
        steps[steps.length - 1]?.id ??
        CiPrepareJob
    );
}

// A log of the CI is a terminal's: its colour codes are not text.
function plain(text: string): string {
    return parseAnsi(text)
        .map((segment) => segment.text)
        .join("");
}

// picked: the job of a local CI run the developer chose to read (#2699, the History's run detail); the log of the job the
// run is at otherwise.
export function useCicdRunLog(dir: string, run: CicdRun, picked?: string): CicdRunLog {
    const [text, setText] = useState("");
    const [flags, setFlags] = useState<{ failedonly?: boolean; truncated?: boolean }>({});
    const offset = useRef(0);
    const panelId = usePanelBlockId();
    const github = run.source === "github";
    const going = run.state === "running";
    const job = run.source === "ci" ? (picked ?? cicdLogJob(run)) : "";
    const waiting = github && cicdIsGoing(run);
    useEffect(() => {
        setText("");
        setFlags({});
        offset.current = 0;
    }, [run.id, job]);
    useEffect(() => {
        if (waiting) {
            return;
        }
        let cancelled = false;
        if (github) {
            fireAndForget(async () => {
                try {
                    const log = await githubRunLog(dir, Number(run.ref), cicdIsRed(run));
                    if (!cancelled) {
                        setText(log?.text ?? "");
                        setFlags({ failedonly: log?.failedonly, truncated: log?.truncated });
                    }
                } catch (e) {
                    console.log("CI/CD run log:", e?.message ?? e);
                }
            });
            return () => {
                cancelled = true;
            };
        }
        const read = () =>
            fireAndForget(async () => {
                const chunk =
                    run.source === "ci"
                        ? await ciLog(dir, run.ref, job, offset.current)
                        : await missionLog(dir, run.ref, offset.current);
                if (cancelled || chunk == null || chunk.size === offset.current) {
                    return;
                }
                offset.current = chunk.size;
                const more = run.source === "ci" ? plain(chunk.text) : chunk.text;
                setText((current) => (current + more).slice(-MaxLogChars));
            });
        read();
        if (!going) {
            return () => {
                cancelled = true;
            };
        }
        const stop = everyInPanel(
            panelId,
            whileShown(run.source === "ci" ? CiLogPollMs : RunLogPollMs),
            read,
            "cicd-run-log"
        );
        return () => {
            cancelled = true;
            stop();
        };
    }, [dir, run.id, run.source, run.ref, job, going, github, waiting, panelId]);
    return { text, shown: !waiting, job: job || undefined, ...flags };
}
