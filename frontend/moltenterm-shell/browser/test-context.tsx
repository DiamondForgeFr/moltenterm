// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The test context chip at the start of the browser's address bar (FR-BRW-017, #962): on a local tab, the branch and
// PR the page is served from; a click opens the version card (#2326, version-card.tsx). It asks wavesrv
// when the tab's server changes, while the tab is shown, and when git changes the served tree; wavesrv answers from
// local reads and the collector's cache, never a gh call.

import { atoms } from "@/app/store/global";
import { waveEventSubscribeSingle } from "@/app/store/wps";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../i18n/i18n";
import { MenuPopover } from "../menu/menu-popover";
import { MissionRouteId, MissionUpdateEvent } from "../mission/mission-client";
import { MissionPaneEvent } from "../pane-status";
import { LaunchEvent } from "../reviews/reviews-launch-client";
import type { LaunchState } from "../reviews/reviews-launch-model";
import { MoltenButton } from "../suite/button";
import { DominoLoader } from "../suite/suite";
import { TabActivity, whileShown } from "../tab-activity";
import { isShowing } from "../tab-activity-model";
import { readWorkspaceProject } from "../workspace-project";
import {
    ChipTone,
    chipView,
    launchServesTarget,
    localAppTarget,
    targetKey,
    TestContextAnswer,
    TestContextCommand,
} from "./test-context-model";

// The card loads the first time a chip opens it: it stays out of the JavaScript every view loads up front
// (NFR-PERF-003, the Perf budgets gate of #2330).
const VersionCard = lazy(() => import("./version-card").then((m) => ({ default: m.VersionCard })));

const TestContextRpcTimeoutMs = 15000;
const TestContextPollMs = 5000;
const TestContextUnfocusedPollMs = 15000;

// Only the unknown chip is muted, a state mark: the others take the secondary button's text.
const ToneClasses: Record<ChipTone, string> = {
    pr: "",
    future: "",
    branch: "",
    unknown: "text-muted",
};

const ToneGlyph: Record<ChipTone, string> = {
    pr: "fa-code-pull-request",
    future: "fa-code-branch",
    branch: "fa-code-branch",
    unknown: "fa-circle-question",
};

function askTestContext(url: string, workspaceDir: string, fresh: boolean): Promise<TestContextAnswer> {
    return TabRpcClient.wshRpcCall(
        TestContextCommand,
        { url, workspacedir: workspaceDir || undefined, fresh },
        { route: MissionRouteId, timeout: TestContextRpcTimeoutMs }
    );
}

export function useTestContext(url: string, workspaceDir: string): { answer: TestContextAnswer; refresh: () => void } {
    const key = targetKey(localAppTarget(url));
    const [answer, setAnswer] = useState<{ key: string; value: TestContextAnswer }>(null);
    const keyRef = useRef(key);
    keyRef.current = key;
    const urlRef = useRef(url);
    urlRef.current = url;
    const ask = useCallback(
        (fresh: boolean) => {
            if (!key) {
                return;
            }
            fireAndForget(async () => {
                try {
                    const value = await askTestContext(urlRef.current, workspaceDir, fresh);
                    if (keyRef.current === key) {
                        setAnswer({ key, value });
                    }
                } catch {
                    // wavesrv restarting: the chip keeps what it showed.
                }
            });
        },
        [key, workspaceDir]
    );
    useEffect(() => {
        if (!key) {
            return;
        }
        ask(true);
        return TabActivity.getInstance().every(
            whileShown(TestContextPollMs, TestContextUnfocusedPollMs),
            (reason) => ask(reason === "resume"),
            "browser-test-context"
        );
    }, [key, ask]);
    useEffect(() => {
        if (!key || !workspaceDir) {
            return;
        }
        // A Reviews Launch that replaces the version on this port keeps the tab's URL: nothing else tells the chip
        // that another checkout now serves it (#1003).
        return waveEventSubscribeSingle({
            eventType: LaunchEvent as WaveEventName,
            scope: workspaceDir,
            handler: (event) => {
                const state = event.data as LaunchState;
                if (launchServesTarget(state, key)) {
                    ask(true);
                }
            },
        });
    }, [key, workspaceDir, ask]);
    const current = answer?.key === key ? answer.value : null;
    const root = current?.root ?? "";
    const project = current?.project ?? "";
    useEffect(() => {
        if (!root) {
            return;
        }
        const unsubscribes = [
            waveEventSubscribeSingle({
                eventType: MissionPaneEvent as WaveEventName,
                scope: root,
                handler: () => isShowing(TabActivity.getInstance().state()) && ask(false),
            }),
        ];
        if (project) {
            unsubscribes.push(
                waveEventSubscribeSingle({
                    eventType: MissionUpdateEvent as WaveEventName,
                    scope: project,
                    handler: () => ask(false),
                })
            );
        }
        return () => unsubscribes.forEach((unsubscribe) => unsubscribe());
    }, [root, project, ask]);
    const refresh = useCallback(() => ask(true), [ask]);
    return { answer: key ? current : null, refresh };
}

// onSwitch: the panel loads another served version in its shown tab (#2326). onAnnotate: the panel starts its annotate
// mode on the shown page (#2327); absent when the page cannot be annotated.
export function TestContextChip({
    url,
    onSwitch,
    onAnnotate,
}: {
    url: string;
    onSwitch?: (url: string) => void;
    onAnnotate?: () => void;
}) {
    const t = useT();
    const workspace = useAtomValue(atoms.workspace);
    const workspaceDir = readWorkspaceProject(workspace).repo;
    const { answer, refresh } = useTestContext(url, workspaceDir);
    const [anchor, setAnchor] = useState<HTMLElement>(null);
    const view = chipView(answer, t);
    if (view == null) {
        return null;
    }
    return (
        <>
            <MoltenButton
                type="button"
                size="sm"
                data-tip={view.title}
                aria-label={view.title}
                aria-expanded={anchor != null}
                onClick={(e) => setAnchor(anchor == null ? e.currentTarget : null)}
                data-testid="browser-test-context"
                data-tone={view.tone}
                className={cn(
                    "flex h-6 max-w-[35%] min-w-0 shrink items-center gap-1.5 text-12",
                    ToneClasses[view.tone]
                )}
            >
                <i className={cn("fa fa-solid shrink-0 text-11", ToneGlyph[view.tone])} aria-hidden />
                <span className="truncate">{view.label}</span>
                {answer.dirty ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" aria-hidden /> : null}
            </MoltenButton>
            {anchor != null ? (
                <MenuPopover
                    anchor={anchor}
                    onClose={() => setAnchor(null)}
                    className="flex flex-col"
                    role="dialog"
                    ariaLabel={t("browser.testContext.cardTitle")}
                    focusManaged
                >
                    <Suspense fallback={<DominoLoader label={t("browser.testContext.cardTitle")} />}>
                        <VersionCard
                            answer={answer}
                            workspaceDir={workspaceDir}
                            onSwitch={onSwitch}
                            onAnnotate={onAnnotate}
                            onDone={() => setAnchor(null)}
                            onChanged={refresh}
                        />
                    </Suspense>
                </MenuPopover>
            ) : null}
        </>
    );
}
