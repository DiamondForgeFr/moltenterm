// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Starting and following a project's declared builds (FR-MC-006, DS-MC-005): the trust prompt the first run of a
// project's commands asks for and the log a run's panels read. The build's row in the overview's band is
// build-run-row.tsx (#2188), the list of recent builds is the Builds and releases tab's (cicd-builds.tsx, #2699).

import { getApi } from "@/app/store/global";
import { fireAndForget } from "@/util/util";
import { useEffect, useRef, useState } from "react";
import { useRestoreFocus } from "../busy-close";
import { DialogFrame } from "../dialog-frame";
import { useT } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { MoltenButton } from "../suite/button";
import { Tag, type TagTone } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { whileShown } from "../tab-activity";
import { everyInPanel, usePanelBlockId } from "../view360/offcarpet-model";
import { pathParent } from "../workspace-project";
import { BuildManifest } from "./builds-model";
import { missionBuilds, missionLog, missionRun, missionTrust } from "./mission-client";
import { RunRecord, RunState, RunStateLabels, UntrustedInfo } from "./mission-model";

const StateTones: Record<RunState, TagTone> = {
    running: "neutral",
    success: "success",
    failure: "danger",
    cancelled: "neutral",
    lost: "warning",
};

export function TrustPrompt({
    projectName,
    dir,
    info,
    onTrust,
    onCancel,
    busy,
    approveOnly,
    bodyKey,
    fill,
}: {
    projectName: string;
    dir: string;
    info: UntrustedInfo;
    onTrust: () => void;
    onCancel: () => void;
    // The trust and the start it allows are on their way (#952): nothing in the prompt can be clicked.
    busy?: boolean;
    // Approve only (#1017): the developer trusts the commands a refused run asked for, and nothing starts.
    approveOnly?: boolean;
    // Says why the commands are asked for, when it is not a refused run (the release setup just wrote them, #1030).
    bodyKey?: string;
    // Takes the whole window, like the release setup it follows (#1047).
    fill?: boolean;
}) {
    const t = useT();
    const cancelRef = useRef<HTMLButtonElement>(null);
    useRestoreFocus();
    // After useRestoreFocus noted where the focus was: autoFocus would come first.
    useEffect(() => {
        cancelRef.current?.focus();
    }, []);
    return (
        <DialogFrame
            role="mc-trust"
            onEscape={busy ? undefined : onCancel}
            title={t(approveOnly ? "mc.trust.approveTitle" : "mc.trust.title", { project: projectName })}
            subtitle={t(bodyKey ?? (approveOnly ? "mc.trust.approveBody" : "mc.trust.body"), { dir })}
            subtitleWraps
            widthClass="w-[560px]"
            fill={fill}
            trapFocus
            onBackdrop={busy ? undefined : onCancel}
            buttons={
                <>
                    <MoltenButton
                        ref={cancelRef}
                        variant="secondary"
                        type="button"
                        onClick={onCancel}
                        disabled={busy}
                        className="px-2 py-1"
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        variant="primary"
                        type="button"
                        onClick={onTrust}
                        disabled={busy}
                        aria-busy={busy}
                        className="inline-flex items-center py-1"
                        data-testid="mc-trust-go"
                    >
                        {busy ? <DominoLoader className="mr-1.5" /> : null}
                        {busy
                            ? t(approveOnly ? "mc.trust.trusting" : "mc.common.starting")
                            : t(approveOnly ? "mc.trust.trust" : "mc.trust.trustAndRun")}
                    </MoltenButton>
                </>
            }
        >
            <div>
                {info.commands.map((c) => (
                    <div key={`${c.kind}:${c.id}`} className="border-b border-border py-1.5 last:border-b-0">
                        <div className="text-12">
                            <Tag className="mr-1.5">{c.kind}</Tag>
                            {c.title || c.id}
                        </div>
                        <code className="block text-11 break-all text-secondary">
                            {c.cwd ? `${c.cwd}$ ` : ""}
                            {c.run}
                        </code>
                    </div>
                ))}
            </div>
        </DialogFrame>
    );
}

type PendingRun = { kind: string; id: string; info: UntrustedInfo };

// Starts a declared command; the first time (or after a change) the user reviews and trusts the project's commands.
export function useStartRun(dir: string, projectName: string) {
    const [pending, setPending] = useState<PendingRun>(null);
    const [error, setError] = useState<string>(null);
    // Resolves to the error, if any; an untrusted start opens the trust prompt.
    const startAsync = async (kind: string, id: string): Promise<string> => {
        setError(null);
        try {
            const result = await missionRun(dir, kind, id);
            if (result?.untrusted) {
                setPending({ kind, id, info: result.untrusted });
            }
            return "";
        } catch (e) {
            return serverErrorText(e);
        }
    };
    const start = (kind: string, id: string) =>
        fireAndForget(async () => {
            const failure = await startAsync(kind, id);
            if (failure) {
                setError(failure);
            }
        });
    const trustAndRun = () =>
        fireAndForget(async () => {
            const run = pending;
            setPending(null);
            try {
                await missionTrust(dir, run.info.hash);
                await missionRun(dir, run.kind, run.id);
            } catch (e) {
                setError(serverErrorText(e));
            }
        });
    const prompt =
        pending != null ? (
            <TrustPrompt
                projectName={projectName}
                dir={dir}
                info={pending.info}
                onTrust={trustAndRun}
                onCancel={() => setPending(null)}
            />
        ) : null;
    return { start, startAsync, prompt, error, clearError: () => setError(null) };
}

function openPath(path: string) {
    getApi().openNativePath(path);
}

// The folder a build was delivered to, in the system's file manager.
export function showBuildInFolder(run: RunRecord) {
    openPath(pathParent(run.artifact));
}

// The log of a run, read from where the last read stopped, every second while the run goes on.
export function useRunLog(run: RunRecord): string {
    const [text, setText] = useState("");
    const offset = useRef(0);
    const panelId = usePanelBlockId();
    useEffect(() => {
        setText("");
        offset.current = 0;
    }, [run.id]);
    useEffect(() => {
        let cancelled = false;
        const read = () =>
            fireAndForget(async () => {
                const chunk = await missionLog(run.dir, run.id, offset.current);
                if (cancelled || chunk == null || chunk.size === offset.current) {
                    return;
                }
                offset.current = chunk.size;
                setText((current) => (current + chunk.text).slice(-512 * 1024));
            });
        read();
        if (run.state !== "running") {
            return () => {
                cancelled = true;
            };
        }
        const stop = everyInPanel(panelId, whileShown(1000), read, "run-log");
        return () => {
            cancelled = true;
            stop();
        };
    }, [run.id, run.state, run.logsize, panelId]);
    return text;
}

export function RunStateBadge({ state }: { state: RunState }) {
    return (
        <Tag tone={StateTones[state]}>
            {state === "running" ? <DominoLoader className="text-accent" /> : null}
            {RunStateLabels[state] ?? state}
        </Tag>
    );
}

// The manifest a finished build left, read again once the run ends.
export function useDeliveredManifest(dir: string, run: RunRecord): BuildManifest {
    const [manifest, setManifest] = useState<BuildManifest>(null);
    useEffect(() => {
        setManifest(null);
        if (run == null || run.state !== "success") {
            return;
        }
        let cancelled = false;
        fireAndForget(async () => {
            const facts = await missionBuilds(dir, false);
            const last = facts?.builds?.find((b) => b.id === run.stepid)?.last ?? null;
            if (!cancelled) {
                setManifest(last);
            }
        });
        return () => {
            cancelled = true;
        };
    }, [dir, run?.id, run?.state]);
    return manifest;
}

