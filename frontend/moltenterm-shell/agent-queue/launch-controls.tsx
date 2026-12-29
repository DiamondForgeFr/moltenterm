// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the developer does with a launch in line, from both surfaces (FR-MC-056, AC4): move it up or down, remove it, start
// it now (above the budget once they confirmed that the computer is loaded), try a failed start again. The surfaces draw
// their own rows; this file is the one copy of the behaviour and of the buttons, so the Project view and Brokk's panel
// never drift apart. The queue's own rules (the order, the budget, the answers) are the engine's.

import { fireAndForget } from "@/util/util";
import { ChevronDown, ChevronUp, Play, RotateCw, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { Popover } from "../suite/popover";
import { useCopiedFlash } from "../suite/use-copied-flash";
import {
    canTryAgain,
    confirmText,
    failureText,
    hasDetail,
    isHeadOfProject,
    isTailOfProject,
    needsHand,
    QueueLaunch,
} from "./agent-queue-model";
import { AgentQueue } from "./agent-queue-store";

const BranchCleanupDialog = lazy(() =>
    import("../mission/branch-cleanup").then((m) => ({ default: m.BranchCleanupDialog }))
);

// Brokk's group closes on a press outside it; the confirmation floats outside it, and a press in it is not outside.
const AnchorAttr = "data-boss-anchor";

export type LaunchControls = {
    // A call to the engine is on its way: its buttons wait.
    busy: boolean;
    // The engine said this computer has no room: the developer is asked before the launch goes above its budget.
    confirming: string | null;
    asking: boolean;
    // What a start that did not work says, in the interface language ("" when none).
    problem: string;
    startEl: HTMLElement | null;
    setStartEl: (el: HTMLElement | null) => void;
    moveUp: () => void;
    moveDown: () => void;
    askRemove: () => void;
    keep: () => void;
    remove: () => void;
    startNow: () => void;
    startAnyway: () => void;
};

export function useLaunchControls(launch: QueueLaunch): LaunchControls {
    const t = useT();
    const [busy, setBusy] = useState(false);
    const [confirming, setConfirming] = useState<string>(null);
    const [asking, setAsking] = useState(false);
    const [problem, setProblem] = useState("");
    const [startEl, setStartEl] = useState<HTMLElement>(null);
    const alive = useRef(true);
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);
    const queue = AgentQueue.getInstance();
    const run = useCallback(
        (work: () => Promise<void>) =>
            fireAndForget(async () => {
                setBusy(true);
                try {
                    await work();
                } finally {
                    if (alive.current) {
                        setBusy(false);
                    }
                }
            }),
        []
    );
    const start = (confirmed: boolean) =>
        run(async () => {
            setProblem("");
            const answer = await queue.startNow(launch.id, confirmed);
            if (!alive.current) {
                return;
            }
            if (answer == null) {
                setProblem(t("agentQueue.unreachable"));
                return;
            }
            setConfirming(answer.status === "confirm" ? (answer.reason ?? "loaded") : null);
            if (answer.status !== "failed" || answer.launch?.state === "started") {
                return;
            }
            setProblem(failureText({ ...launch, errorcode: answer.errorcode || answer.launch?.errorcode || "other" }));
        });
    return {
        busy,
        confirming,
        asking,
        problem,
        startEl,
        setStartEl,
        moveUp: () => run(async () => void (await queue.move(launch.id, "up"))),
        moveDown: () => run(async () => void (await queue.move(launch.id, "down"))),
        askRemove: () => setAsking(true),
        keep: () => {
            setAsking(false);
            setConfirming(null);
        },
        remove: () =>
            run(async () => {
                await queue.remove(launch.id);
            }),
        startNow: () => start(false),
        startAnyway: () => start(true),
    };
}

// "Start #419 now?": what the engine said about the computer, and the two answers. It floats at the Start now button.
export function StartConfirm({ launch, controls }: { launch: QueueLaunch; controls: LaunchControls }) {
    const t = useT();
    if (controls.confirming == null || controls.startEl == null) {
        return null;
    }
    const title = t("agentQueue.confirm.title", { ticket: launch.ticket });
    return (
        <Popover
            anchor={controls.startEl}
            placement="bottom-end"
            gap={6}
            flip
            onClose={controls.keep}
            className="mt-q-pop"
            role="dialog"
            aria-label={title}
            {...{ [AnchorAttr]: "" }}
            data-testid="launch-confirm"
        >
            <h4 className="mt-q-pop-title">{title}</h4>
            <Callout tone="warning" compact plain>
                {confirmText(controls.confirming)}
            </Callout>
            <div className="mt-q-pop-btns">
                <MoltenButton
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={controls.keep}
                    data-testid="launch-confirm-keep"
                >
                    {t("agentQueue.confirm.keep")}
                </MoltenButton>
                <MoltenButton
                    type="button"
                    variant="primary"
                    size="sm"
                    disabled={controls.busy}
                    onClick={controls.startAnyway}
                    data-testid="launch-confirm-go"
                >
                    {t("agentQueue.confirm.go")}
                </MoltenButton>
            </div>
        </Popover>
    );
}

// The question that comes before a removal, in the row: the brief goes with the launch.
export function RemoveAsk({ controls }: { controls: LaunchControls }) {
    const t = useT();
    if (!controls.asking) {
        return null;
    }
    return (
        <div className="mt-q-ask" role="group" aria-label={t("agentQueue.removeAsk")} data-testid="launch-ask">
            <span className="mt-q-ask-text">{t("agentQueue.removeAsk")}</span>
            <MoltenButton type="button" variant="secondary" size="sm" onClick={controls.keep}>
                {t("agentQueue.keep")}
            </MoltenButton>
            <MoltenButton
                type="button"
                variant="destructive"
                size="sm"
                disabled={controls.busy}
                onClick={controls.remove}
                data-testid="launch-ask-remove"
            >
                {t("agentQueue.removeShort")}
            </MoltenButton>
        </div>
    );
}

export function StartNowButton({
    launch,
    controls,
    variant,
}: {
    launch: QueueLaunch;
    controls: LaunchControls;
    variant: "link" | "ghost";
}) {
    const t = useT();
    return (
        <MoltenButton
            ref={controls.setStartEl}
            type="button"
            variant={variant}
            tone="accent"
            size="sm"
            disabled={controls.busy}
            onClick={controls.startNow}
            aria-label={t("agentQueue.startNowName", { ticket: launch.ticket })}
            data-testid="launch-start-now"
            className="mt-q-btn"
        >
            <Play size={11} fill="currentColor" strokeWidth={0} aria-hidden />
            {t("agentQueue.startNow")}
        </MoltenButton>
    );
}

// Up, down and remove: the three icons of a launch that waits. The head of its project's line cannot go up, its tail
// cannot go down; the engine moves a launch within its own project.
export function MoveButtons({
    launch,
    all,
    controls,
}: {
    launch: QueueLaunch;
    all: readonly QueueLaunch[];
    controls: LaunchControls;
}) {
    const t = useT();
    const head = isHeadOfProject(launch);
    const tail = isTailOfProject(launch, all);
    const icon = (label: string, testId: string, onClick: () => void, disabled: boolean, children: React.ReactNode) => (
        <MoltenButton
            type="button"
            variant="icon"
            size="sm"
            disabled={disabled || controls.busy}
            onClick={onClick}
            data-tip={label}
            aria-label={label}
            data-testid={testId}
        >
            {children}
        </MoltenButton>
    );
    return (
        <>
            {icon(t("agentQueue.moveUp"), "launch-up", controls.moveUp, head, <ChevronUp size={13} aria-hidden />)}
            {icon(
                t("agentQueue.moveDown"),
                "launch-down",
                controls.moveDown,
                tail,
                <ChevronDown size={13} aria-hidden />
            )}
            {icon(t("agentQueue.remove"), "launch-remove", controls.askRemove, false, <X size={13} aria-hidden />)}
        </>
    );
}

type FailureVariant = "link" | "ghost";

function CleanBranches({ dir, variant }: { dir: string; variant: FailureVariant }) {
    const t = useT();
    const [open, setOpen] = useState(false);
    return (
        <>
            <MoltenButton
                type="button"
                variant={variant}
                size="sm"
                onClick={() => setOpen(true)}
                data-testid="launch-clean-branches"
            >
                {t("mc.branches.title")}
            </MoltenButton>
            {open ? (
                <Suspense fallback={null}>
                    <BranchCleanupDialog
                        dir={dir}
                        onClose={() => setOpen(false)}
                        onCleaned={() => AgentQueue.getInstance().load()}
                    />
                </Suspense>
            ) : null}
        </>
    );
}

function CopyDetail({ launch, variant }: { launch: QueueLaunch; variant: FailureVariant }) {
    const t = useT();
    const [copied, flashCopied] = useCopiedFlash();
    return (
        <MoltenButton
            type="button"
            variant={variant}
            size="sm"
            onClick={() =>
                fireAndForget(async () => {
                    await navigator.clipboard.writeText(launch.error ?? "");
                    flashCopied();
                })
            }
            data-testid="launch-copy-detail"
        >
            {copied ? t("agentQueue.copied") : t("agentQueue.copyDetail")}
        </MoltenButton>
    );
}

// What a launch that did not start offers: try again where trying again can work, what the sentence points to (Clean
// branches for a branch left, the detail for a failure the log explains), and Remove.
// remove: the word Remove among the buttons (the Project view), or none (Brokk's card ends its row with the icon).
export function FailureActions({
    launch,
    controls,
    variant,
    remove,
}: {
    launch: QueueLaunch;
    controls: LaunchControls;
    variant: FailureVariant;
    remove: boolean;
}) {
    const t = useT();
    if (!needsHand(launch)) {
        return null;
    }
    return (
        <>
            {canTryAgain(launch) ? (
                <MoltenButton
                    ref={controls.setStartEl}
                    type="button"
                    variant={variant}
                    tone="accent"
                    size="sm"
                    disabled={controls.busy}
                    onClick={controls.startNow}
                    data-testid="launch-try-again"
                    className="mt-q-btn"
                >
                    <RotateCw size={11} aria-hidden />
                    {t("agentQueue.tryAgain")}
                </MoltenButton>
            ) : null}
            {launch.errorcode === "branchleft" ? <CleanBranches dir={launch.dir} variant={variant} /> : null}
            {hasDetail(launch) ? <CopyDetail launch={launch} variant={variant} /> : null}
            {remove ? (
                <MoltenButton
                    type="button"
                    variant={variant}
                    size="sm"
                    disabled={controls.busy}
                    onClick={controls.askRemove}
                    data-testid="launch-remove"
                >
                    {t("agentQueue.removeShort")}
                </MoltenButton>
            ) : null}
        </>
    );
}

// The ✕ that ends a card's row of actions.
export function RemoveIcon({ controls }: { controls: LaunchControls }) {
    const t = useT();
    return (
        <MoltenButton
            type="button"
            variant="icon"
            size="sm"
            disabled={controls.busy}
            onClick={controls.askRemove}
            data-tip={t("agentQueue.remove")}
            aria-label={t("agentQueue.remove")}
            data-testid="launch-remove"
        >
            <X size={13} aria-hidden />
        </MoltenButton>
    );
}
