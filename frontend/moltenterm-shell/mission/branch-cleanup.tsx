// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Branch cleaning from the Project header (FR-MC-017), as Notulia's BranchCleanupDialog: the plan first, what would go
// and what stays with why, then nothing leaves without a click on the delete button. wavesrv checks each branch again
// before deleting it: the plan shown is not trusted blindly.

import { getApi } from "@/app/store/global";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useRestoreFocus } from "../busy-close";
import { DialogFrame } from "../dialog-frame";
import { t, tCount, useT, useTCount } from "../i18n/i18n";
import { serverErrorText, serverText, ServerText } from "../i18n/server-text";
import { showPanel } from "../review/review-panels";
import { DurableSession, sessionName } from "../sessions/sessions-model";
import { DurableSessions } from "../sessions/sessions-store";
import { MoltenButton } from "../suite/button";
import { InlineConfirm } from "../suite/inline-confirm";
import { DominoLoader } from "../suite/suite";
import { viewNameText } from "../workspace-views/workspace-views-model";
import type { WorktreeTerminal } from "../worktree-model";
import {
    ClosedBranchActions,
    closedPrReason,
    ResourceBranchActions,
    resourceReason,
    tidyFolders,
} from "./branch-cleanup-actions";
import {
    branchesAutoDelete,
    branchesClean,
    BranchesCleanResult,
    branchesCloseAndClean,
    branchesDiscard,
    branchesPlan,
    BranchesPlan,
    branchesTidy,
    BranchKeepReason,
    BranchPlan,
} from "./mission-client";

type PrKeepReason =
    | "commits-after-pr"
    | "not-in-pr"
    | "worktree-changes"
    | "worktree-in-use"
    | "worktree-operation"
    | "worktree-process"
    | "worktree-commits"
    | "resources"
    | "closed-pr";

const OperationKeys: Record<string, string> = {
    rebase: "mc.branches.operation.rebase",
    merge: "mc.branches.operation.merge",
    "cherry-pick": "mc.branches.operation.cherryPick",
    revert: "mc.branches.operation.revert",
    bisect: "mc.branches.operation.bisect",
};

const TreeToolKeys: Record<string, string> = {
    moltenterm: "mc.branches.tool.moltenterm",
    "claude-code": "mc.branches.tool.claudeCode",
    conductor: "mc.branches.tool.conductor",
    codex: "mc.branches.tool.codex",
};

const KeepReasonKeys: Record<Exclude<BranchKeepReason, PrKeepReason>, string> = {
    protected: "mc.branches.keep.protected",
    "not-on-trunk": "mc.branches.keep.notOnTrunk",
    "content-unknown": "mc.branches.keep.contentUnknown",
    "checked-out": "mc.branches.keep.checkedOut",
    "open-pr": "mc.branches.keep.openPr",
    "pr-unknown": "mc.branches.keep.prUnknown",
    "pr-assets": "mc.branches.keep.prAssets",
    "tool-branch": "mc.branches.keep.tool",
    "worktree-refused": "mc.branches.keep.worktreeRefused",
};

export function branchLabel(b: BranchPlan): string {
    return b.remote ? `origin/${b.name}` : b.name;
}

// A session holding a merged PR's worktree open (#932): its terminal's block, and its name as the Sessions list shows
// it (else its tab's name).
export type BranchHolder = { blockid: string; name: string };

export function branchHolders(b: BranchPlan, sessions: DurableSession[], home: string): BranchHolder[] {
    if (b.reason !== "worktree-in-use" || b.remote) {
        return [];
    }
    return (b.terminals ?? []).map((term: WorktreeTerminal) => {
        const session = (sessions ?? []).find((s) => s.blockid === term.blockid);
        const name = session
            ? sessionName(session, home)
            : viewNameText((term.tab ?? "").trim(), t) || t("sessions.terminal");
        return { blockid: term.blockid, name };
    });
}

export function holdersText(holders: BranchHolder[]): string {
    return [...new Set(holders.map((h) => h.name))].join(", ");
}

export function processesText(b: BranchPlan): string {
    if (b.processestext) {
        return b.processestext;
    }
    return (b.processes ?? []).map((p) => `${p.name} (${p.pid})`).join(", ");
}

// A worktree another tool made, outside the project or locked (#1028): which tool, locked, outside, the ignored files
// that go with it. The folder itself is named on its own line.
export function treeFacts(b: BranchPlan): string[] {
    const toolKey = TreeToolKeys[b.tool ?? ""];
    const tool = toolKey ? t(toolKey) : null;
    const rtn: string[] = [];
    if (b.locked) {
        rtn.push(tool ? t("mc.branches.tree.lockedBy", { tool }) : t("mc.branches.tree.locked"));
    } else if (tool) {
        rtn.push(t("mc.branches.tree.madeBy", { tool }));
    }
    if (b.outside) {
        rtn.push(t("mc.branches.tree.outside"));
    }
    if (b.ignoredfiles > 0) {
        rtn.push(tCount("mc.branches.tree.ignored", b.ignoredfiles));
    }
    return rtn;
}

// Why a branch goes or stays, as the list shows it next to the branch (#571); a worktree held open names who holds it.
// A worktree's branch merged without a pull request (#1028) says so by its trunk instead of "merged in #N".
export function branchReason(b: BranchPlan, trunk: string, holders?: BranchHolder[]): string {
    const noPr = !(b.pr > 0);
    switch (b.reason) {
        case "merged-worktree":
            return noPr
                ? t("mc.branches.reason.onTrunkWorktree", { trunk })
                : t("mc.branches.reason.mergedWorktree", { pr: b.pr });
        case "worktree-operation": {
            const key = OperationKeys[b.operation ?? ""] ?? "mc.branches.operation.other";
            return t("mc.branches.keep.worktreeOperation", { operation: t(key) });
        }
        case "worktree-process":
            return tCount("mc.branches.keep.worktreeProcess", b.processes?.length ?? 0, {
                processes: processesText(b),
            });
        case "worktree-commits":
            return t("mc.branches.keep.worktreeCommits", { trunk });
        case "resources":
            return resourceReason(b);
        case "closed-pr":
            return closedPrReason(b);
    }
    if (noPr && b.reason === "worktree-changes") {
        return t("mc.branches.keep.worktreeChangesNoPr");
    }
    if (noPr && b.reason === "worktree-in-use") {
        return holders?.length > 0
            ? tCount("mc.branches.keep.worktreeHeldByNoPr", holders.length, { sessions: holdersText(holders) })
            : t("mc.branches.keep.worktreeInUseNoPr");
    }
    switch (b.reason) {
        case "merged-pr":
            return t("mc.branches.reason.mergedPr", { pr: b.pr });
        case "on-trunk":
            return t("mc.branches.reason.onTrunk", { trunk });
        case "patches-on-trunk":
            return t("mc.branches.reason.patchesOnTrunk", { trunk });
        case "commits-after-pr":
            return t("mc.branches.reason.commitsAfterPr", { pr: b.pr });
        case "merged-pr-worktree":
            return t("mc.branches.reason.mergedPrWorktree", { pr: b.pr });
        case "not-in-pr":
            return t("mc.branches.keep.notInPr", { pr: b.pr });
        case "worktree-changes":
            return t("mc.branches.keep.worktreeChanges", { pr: b.pr });
        case "worktree-in-use":
            if (holders?.length > 0) {
                return tCount("mc.branches.keep.worktreeHeldBy", holders.length, {
                    pr: b.pr,
                    sessions: holdersText(holders),
                });
            }
            return t("mc.branches.keep.worktreeInUse", { pr: b.pr });
    }
    const key = KeepReasonKeys[b.reason as keyof typeof KeepReasonKeys];
    return key ? t(key) : (b.reason ?? "");
}

// wavesrv keeps develop, main and their origin/ copies with the reason "protected", and no other branch (#920).
export function isMainBranch(b: BranchPlan): boolean {
    return b.action === "keep" && b.reason === "protected";
}

// A main branch takes the shell's info blue, apart from the delete red and the warning amber, so the secondary
// branches stand out at a glance; its reason stays next to it, the colour is never the only signal (#920).
export function KeptBranchRow({
    branch,
    trunk,
    holders,
}: {
    branch: BranchPlan;
    trunk: string;
    holders?: BranchHolder[];
}) {
    const main = isMainBranch(branch);
    return (
        <div className="flex items-center gap-2 py-0.5" data-main-branch={main ? "true" : undefined}>
            <i className={cn("fa fa-solid fa-code-branch w-3.5 text-11", main ? "text-info" : "text-muted")} />
            <code className={main ? "text-info" : undefined}>{branchLabel(branch)}</code>
            <span className="text-muted" data-tip={branch.worktree}>
                — {branchReason(branch, trunk, holders)}
            </span>
        </div>
    );
}

// The sessions holding a merged PR's worktree open (#932): Show the session takes the window to it; Close the session
// and clean asks first, naming them and saying a running agent stops. wavesrv offers it only while nothing is
// uncommitted in the worktree (worktree-in-use), and checks that again before closing anything.
export function HeldBranchActions({
    branch,
    holders,
    busy,
    confirming,
    setConfirming,
    onShow,
    onCloseAndClean,
}: {
    branch: BranchPlan;
    holders: BranchHolder[];
    busy: boolean;
    confirming: boolean;
    setConfirming: (confirming: boolean) => void;
    onShow: (holder: BranchHolder) => void;
    onCloseAndClean: () => void;
}) {
    const t = useT();
    const tCount = useTCount();
    if (holders.length === 0) {
        return null;
    }
    const sessions = holdersText(holders);
    if (confirming) {
        return (
            <InlineConfirm
                tone="danger"
                label={tCount("mc.branches.closeTitle", holders.length, { sessions })}
                className="my-1 ml-5.5"
                data-testid="close-and-clean-confirm"
                actions={
                    <>
                        <MoltenButton
                            variant="secondary"
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirming(false)}
                            className="px-2 py-1"
                        >
                            {t("common.cancel")}
                        </MoltenButton>
                        <MoltenButton
                            variant="destructive"
                            type="button"
                            disabled={busy}
                            onClick={onCloseAndClean}
                            className="flex items-center gap-1.5 py-1"
                        >
                            {busy ? <DominoLoader /> : <i className="fa fa-solid fa-power-off text-11" />}
                            {t("mc.branches.closeAndCleanConfirm")}
                        </MoltenButton>
                    </>
                }
            >
                <div className="text-12 text-primary">
                    {tCount("mc.branches.closeConfirm", holders.length, { sessions, branch: branch.name })}
                </div>
            </InlineConfirm>
        );
    }
    return (
        <div className="mb-1 ml-5.5 flex flex-wrap items-center gap-1.5" data-testid="held-branch-actions">
            {holders.map((h) => (
                <MoltenButton
                    key={h.blockid}
                    variant="secondary"
                    type="button"
                    disabled={busy}
                    onClick={() => onShow(h)}
                    className="px-2 py-1"
                >
                    {holders.length === 1
                        ? t("mc.branches.showSession")
                        : t("mc.branches.showNamed", { session: h.name })}
                </MoltenButton>
            ))}
            {/* Another tool's worktree is checked in the list once its sessions are closed, never closed and cleaned here (#1028). */}
            {branch.tool === "moltenterm" ? (
                <MoltenButton
                    variant="secondary"
                    type="button"
                    disabled={busy}
                    onClick={() => setConfirming(true)}
                    className="px-2 py-1 text-danger"
                >
                    {tCount("mc.branches.closeAndClean", holders.length)}
                </MoltenButton>
            ) : null}
        </div>
    );
}

function homeDir(): string {
    try {
        return getApi()?.getHomeDir?.() ?? "";
    } catch {
        return "";
    }
}

// cleanErrorLines words the branches the cleaning could not delete; a kept branch's reason is worded as the list does.
export function cleanErrorLines(result: BranchesCleanResult, trunk: string): string[] {
    return (result?.errors ?? []).map((english, i) => {
        const text: ServerText = result.errorstext?.[i];
        if (text?.code !== "mission.branches.kept") {
            return serverText(text, english);
        }
        const vars = text.vars ?? {};
        const plan = {
            name: vars.branch,
            remote: false,
            action: "keep",
            reason: vars.reason,
            pr: Number(vars.pr) || 0,
            processestext: vars.processes,
            operation: vars.operation,
        };
        return serverText({ ...text, vars: { ...vars, reason: branchReason(plan as BranchPlan, trunk) } }, english);
    });
}

export function cleanResultLine(result: BranchesCleanResult): string {
    return result.failed
        ? tCount("mc.branches.resultFailed", result.deleted.length, { failed: result.failed })
        : tCount("mc.branches.result", result.deleted.length);
}

// What moving a resource branch into pr-assets did (#2606): where it went, how many files were copied (none when they
// were already there), how many pull requests, tickets and comments had links rewritten, and why the branch stayed when
// it did.
export function tidyResultLines(result: BranchesCleanResult, b: BranchPlan, trunk: string): string[] {
    const deleted = result.failed === 0 && (result.deleted ?? []).length > 0;
    const lines = [
        deleted
            ? t("mc.branches.tidy.done", { branch: b.name, folders: tidyFolders(b) })
            : t("mc.branches.tidy.notDeleted", { branch: b.name }),
    ];
    if ((result.copied ?? 0) > 0) {
        lines.push(tCount("mc.branches.tidy.copied", result.copied));
    } else if (deleted) {
        lines.push(t("mc.branches.tidy.alreadyThere"));
    }
    if ((result.rewritten ?? 0) > 0) {
        lines.push(tCount("mc.branches.tidy.rewritten", result.rewritten));
    }
    return [...lines, ...cleanErrorLines(result, trunk)];
}

// A branch with a local copy and one on origin is one branch: its action sits under the first row of its name.
export function firstOfName(rows: BranchPlan[], b: BranchPlan): boolean {
    return rows.find((row) => row.name === b.name) === b;
}

// The branches that hold images and mockups of pull requests and tickets (#2606), a group of their own like the
// worktrees of other tools: each row names what it serves, and the first of each branch offers to move it. Nothing is
// deleted before the confirmation, which says where the files go.
export function ResourceBranchesGroup({
    rows,
    trunk,
    busy,
    confirming,
    setConfirming,
    onTidy,
}: {
    rows: BranchPlan[];
    trunk: string;
    busy: boolean;
    confirming: string;
    setConfirming: (name: string) => void;
    onTidy: (branch: BranchPlan) => void;
}) {
    const t = useT();
    return (
        <div data-testid="resource-branches">
            <div className="mb-0.5 font-medium text-muted">
                {t("mc.branches.resourcesTitle", { count: rows.length })}
            </div>
            <p className="mb-1.5 text-12 text-muted">{t("mc.branches.resourcesHint")}</p>
            {rows.map((b) => (
                <div key={branchLabel(b)}>
                    <KeptBranchRow branch={b} trunk={trunk} />
                    {firstOfName(rows, b) ? (
                        <ResourceBranchActions
                            branch={b}
                            busy={busy}
                            confirming={confirming === b.name}
                            setConfirming={(on) => setConfirming(on ? b.name : null)}
                            onTidy={() => onTidy(b)}
                        />
                    ) : null}
                </div>
            ))}
        </div>
    );
}

export function BranchCleanupDialog({
    dir,
    onClose,
    onCleaned,
}: {
    dir: string;
    onClose: () => void;
    onCleaned: () => void;
}) {
    const t = useT();
    const tCount = useTCount();
    const [plan, setPlan] = useState<BranchesPlan>(null);
    const [error, setError] = useState<string>(null);
    const [busy, setBusy] = useState(false);
    const [result, setResult] = useState<BranchesCleanResult>(null);
    // null while the offer is unanswered in this dialog, then "on" or "later".
    const [offerAnswer, setOfferAnswer] = useState<"on" | "later">(null);
    const [offerBusy, setOfferBusy] = useState(false);
    // A branch whose sessions were closed and cleaned (#932): its result line, and the plan read again.
    const [closing, setClosing] = useState<string>(null);
    const [confirmingClose, setConfirmingClose] = useState<string>(null);
    const [closedLines, setClosedLines] = useState<string[]>(null);
    // A resource branch being moved into pr-assets, a closed pull request's branch being deleted (#2606): the one whose
    // confirmation is open, and the one the call is running for.
    const [confirmingTidy, setConfirmingTidy] = useState<string>(null);
    const [confirmingDiscard, setConfirmingDiscard] = useState<string>(null);
    const [acting, setActing] = useState<string>(null);
    const [planRound, setPlanRound] = useState(0);
    // The worktrees of other tools, outside or locked the developer checked (#1028): none until they do.
    const [checkedTrees, setCheckedTrees] = useState<Set<string>>(() => new Set());
    const sessionsData = useAtomValue(DurableSessions.getInstance().dataAtom);
    useEffect(() => {
        let cancelled = false;
        fireAndForget(async () => {
            try {
                const next = await branchesPlan(dir);
                if (!cancelled) {
                    setPlan(next);
                    setCheckedTrees(new Set());
                }
            } catch (e) {
                if (!cancelled) {
                    setError(serverErrorText(e));
                }
            }
        });
        return () => {
            cancelled = true;
        };
    }, [dir, planRound]);
    const home = homeDir();
    const holdersOf = (b: BranchPlan) => branchHolders(b, sessionsData?.sessions, home);
    const showHolder = (holder: BranchHolder) =>
        fireAndForget(async () => {
            try {
                await showPanel(holder.blockid);
                onClose();
            } catch (e) {
                setError(serverErrorText(e));
            }
        });
    const closeAndClean = (b: BranchPlan) =>
        fireAndForget(async () => {
            setClosing(b.name);
            setError(null);
            try {
                const res = await branchesCloseAndClean(
                    dir,
                    b.name,
                    holdersOf(b).map((h) => h.blockid)
                );
                setClosedLines([cleanResultLine(res), ...cleanErrorLines(res, trunk)]);
                onCleaned();
                setPlanRound((n) => n + 1);
            } catch (e) {
                setError(serverErrorText(e));
            } finally {
                setClosing(null);
                setConfirmingClose(null);
            }
        });
    const tidy = (b: BranchPlan) =>
        fireAndForget(async () => {
            setActing(b.name);
            setError(null);
            try {
                const res = await branchesTidy(dir, b.name);
                setClosedLines(tidyResultLines(res, b, trunk));
                onCleaned();
                setPlanRound((n) => n + 1);
            } catch (e) {
                setError(serverErrorText(e));
            } finally {
                setActing(null);
                setConfirmingTidy(null);
            }
        });
    const headsOf = (name: string) =>
        (plan?.branches ?? []).filter((b) => b.name === name && b.head).map((b) => b.head);
    const discard = (b: BranchPlan) =>
        fireAndForget(async () => {
            setActing(b.name);
            setError(null);
            try {
                const res = await branchesDiscard(dir, b.name, headsOf(b.name));
                setClosedLines([cleanResultLine(res), ...cleanErrorLines(res, trunk)]);
                onCleaned();
                setPlanRound((n) => n + 1);
            } catch (e) {
                setError(serverErrorText(e));
            } finally {
                setActing(null);
                setConfirmingDiscard(null);
            }
        });
    const goingAll = (plan?.branches ?? []).filter((b) => b.action === "delete");
    const toCheck = goingAll.filter((b) => b.confirm);
    const regularGoing = goingAll.filter((b) => !b.confirm);
    const going = goingAll.filter((b) => !b.confirm || checkedTrees.has(b.worktree));
    const toggleTree = (tree: string) =>
        setCheckedTrees((prev) => {
            const next = new Set(prev);
            if (next.has(tree)) {
                next.delete(tree);
            } else {
                next.add(tree);
            }
            return next;
        });
    const kept = (plan?.branches ?? []).filter((b) => b.action === "keep");
    const resources = kept.filter((b) => b.reason === "resources");
    const staying = kept.filter((b) => b.reason !== "resources");
    const nothingToDelete = plan != null && goingAll.length === 0;
    const trunk = plan?.trunk || t("mc.builds.theTrunk");
    const answerOffer = (enable: boolean) =>
        fireAndForget(async () => {
            setOfferBusy(true);
            setError(null);
            try {
                await branchesAutoDelete(dir, enable);
                setOfferAnswer(enable ? "on" : "later");
            } catch (e) {
                setError(serverErrorText(e));
            } finally {
                setOfferBusy(false);
            }
        });
    const closeRef = useRef<HTMLButtonElement>(null);
    useRestoreFocus();
    // Cancel takes the focus after useRestoreFocus noted where it was (autoFocus would come first), so Enter keeps
    // every branch; once the result shows, the delete button that had it is gone and Close takes it.
    useEffect(() => {
        closeRef.current?.focus();
    }, [result]);
    const clean = () =>
        fireAndForget(async () => {
            setBusy(true);
            setError(null);
            try {
                const trees = going.filter((b) => b.confirm).map((b) => b.worktree);
                setResult(await branchesClean(dir, [...new Set(going.map((b) => b.name))], trees));
                onCleaned();
            } catch (e) {
                setError(serverErrorText(e));
            } finally {
                setBusy(false);
            }
        });
    return (
        <DialogFrame
            role="branch-cleanup"
            onEscape={busy ? undefined : onClose}
            title={t("mc.branches.title")}
            subtitle={t("mc.branches.intro", { trunk })}
            subtitleWraps
            widthClass="w-[620px]"
            trapFocus
            onBackdrop={onClose}
            buttons={
                <>
                    <MoltenButton
                        ref={closeRef}
                        variant="secondary"
                        type="button"
                        onClick={onClose}
                        className="px-2 py-1"
                    >
                        {result || nothingToDelete ? t("common.close") : t("common.cancel")}
                    </MoltenButton>
                    {/* No button with nothing to delete: a disabled red "Delete 0 branches" still looks clickable. */}
                    {!result && going.length > 0 ? (
                        <MoltenButton
                            variant="destructive"
                            type="button"
                            disabled={busy}
                            onClick={clean}
                            className="flex items-center gap-1.5 py-1"
                        >
                            {busy ? <DominoLoader /> : <i className="fa fa-solid fa-trash-can text-11" />}
                            {tCount("mc.branches.delete", going.length)}
                        </MoltenButton>
                    ) : null}
                </>
            }
        >
            <div data-testid="branch-cleanup">
                {error ? (
                    <div className="mb-2 rounded-4 border border-error/40 bg-error/10 px-2 py-1.5 text-danger">
                        {error}
                    </div>
                ) : null}
                {plan == null && error == null ? (
                    <div className="flex items-center gap-2 text-muted">
                        <DominoLoader />
                        {t("mc.branches.comparing", { trunk })}
                    </div>
                ) : null}
                {result ? (
                    <div className="flex flex-col gap-1">
                        <p className="text-13 leading-5 text-primary" data-testid="cleanup-result">
                            {cleanResultLine(result)}
                        </p>
                        {cleanErrorLines(result, trunk).map((e, i) => (
                            <p key={i} className="text-muted">
                                {e}
                            </p>
                        ))}
                    </div>
                ) : plan ? (
                    <div className="flex flex-col gap-4">
                        {closedLines ? (
                            <div
                                className="flex flex-col gap-0.5 rounded-6 border border-border px-3 py-2 text-12"
                                role="status"
                                data-testid="close-and-clean-result"
                            >
                                {closedLines.map((line, i) => (
                                    <p key={i} className={i === 0 ? "text-primary" : "text-muted"}>
                                        {line}
                                    </p>
                                ))}
                            </div>
                        ) : null}
                        {plan.autodeleteoffer && offerAnswer !== "later" ? (
                            <AutoDeleteOffer done={offerAnswer === "on"} busy={offerBusy} onAnswer={answerOffer} />
                        ) : null}
                        {regularGoing.length > 0 || toCheck.length === 0 ? (
                            <div>
                                <div className="mb-1.5 font-medium text-muted">
                                    {t("mc.branches.wouldGo", { count: regularGoing.length })}
                                </div>
                                {regularGoing.length === 0 ? (
                                    <p className="text-muted">{t("mc.branches.nothing")}</p>
                                ) : null}
                                {regularGoing.map((b) => (
                                    <div key={branchLabel(b)} className="flex items-center gap-2 py-0.5">
                                        <i className="fa fa-solid fa-trash-can w-3.5 text-11 text-error" />
                                        <code>{branchLabel(b)}</code>
                                        {b.reason ? (
                                            <span className="text-muted" data-tip={b.worktree}>
                                                — {branchReason(b, trunk)}
                                            </span>
                                        ) : null}
                                    </div>
                                ))}
                            </div>
                        ) : null}
                        {toCheck.length > 0 ? (
                            <CheckedTreesGroup
                                branches={toCheck}
                                trunk={trunk}
                                checked={checkedTrees}
                                disabled={busy}
                                onToggle={toggleTree}
                            />
                        ) : null}
                        {resources.length > 0 ? (
                            <ResourceBranchesGroup
                                rows={resources}
                                trunk={trunk}
                                busy={closing != null || acting != null || busy}
                                confirming={confirmingTidy}
                                setConfirming={setConfirmingTidy}
                                onTidy={tidy}
                            />
                        ) : null}
                        <div hidden={staying.length === 0 && resources.length > 0}>
                            <div className="mb-1.5 font-medium text-muted">
                                {t("mc.branches.stay", { count: staying.length })}
                            </div>
                            {staying.map((b) => {
                                const holders = holdersOf(b);
                                return (
                                    <div key={branchLabel(b)}>
                                        <KeptBranchRow branch={b} trunk={trunk} holders={holders} />
                                        <HeldBranchActions
                                            branch={b}
                                            holders={holders}
                                            busy={closing != null || acting != null || busy}
                                            confirming={confirmingClose === b.name}
                                            setConfirming={(on) => setConfirmingClose(on ? b.name : null)}
                                            onShow={showHolder}
                                            onCloseAndClean={() => closeAndClean(b)}
                                        />
                                        {firstOfName(staying, b) ? (
                                            <ClosedBranchActions
                                                branch={b}
                                                busy={closing != null || acting != null || busy}
                                                confirming={confirmingDiscard === b.name}
                                                setConfirming={(on) => setConfirmingDiscard(on ? b.name : null)}
                                                onDiscard={() => discard(b)}
                                            />
                                        ) : null}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                ) : null}
            </div>
        </DialogFrame>
    );
}

// The merged branches held by a worktree another tool made, one outside the project or a locked one (#1028): each goes
// with its folder only once checked, and the row names that folder, so nothing is deleted the developer did not see.
export function CheckedTreesGroup({
    branches,
    trunk,
    checked,
    disabled,
    onToggle,
}: {
    branches: BranchPlan[];
    trunk: string;
    checked: Set<string>;
    disabled: boolean;
    onToggle: (tree: string) => void;
}) {
    const t = useT();
    return (
        <div data-testid="checked-trees">
            <div className="mb-0.5 font-medium text-muted">
                {t("mc.branches.otherTrees", { count: branches.length })}
            </div>
            <p className="mb-1.5 text-12 text-muted">{t("mc.branches.otherTreesHint")}</p>
            {branches.map((b) => {
                const facts = treeFacts(b);
                return (
                    <label
                        key={branchLabel(b)}
                        className="flex cursor-pointer items-start gap-2 rounded-4 py-1 hover:bg-hover"
                        data-testid="checked-tree"
                    >
                        <input
                            type="checkbox"
                            className="mt-0.5 cursor-pointer"
                            checked={checked.has(b.worktree)}
                            disabled={disabled}
                            onChange={() => onToggle(b.worktree)}
                        />
                        <span className="flex min-w-0 flex-col">
                            <span>
                                <code>{branchLabel(b)}</code>
                                <span className="text-muted"> — {branchReason(b, trunk)}</span>
                            </span>
                            <span className="break-all text-12 text-secondary">
                                {t("mc.branches.deletesFolder", { path: b.worktree })}
                            </span>
                            {facts.length > 0 ? <span className="text-12 text-muted">{facts.join(" · ")}</span> : null}
                        </span>
                    </label>
                );
            })}
        </div>
    );
}

// The one-time offer to let GitHub delete head branches on merge, so they stop piling up (#571). It changes the
// repository setting only on Turn on; either answer is remembered by wavesrv and the offer is not made again.
function AutoDeleteOffer({
    done,
    busy,
    onAnswer,
}: {
    done: boolean;
    busy: boolean;
    onAnswer: (enable: boolean) => void;
}) {
    const t = useT();
    if (done) {
        return (
            <div
                className="rounded-6 border border-border px-3 py-2 text-12 text-secondary"
                data-testid="autodelete-offer"
            >
                <i className="fa fa-solid fa-check mr-1.5 text-11 text-success" />
                {t("mc.branches.autoDeleteDone")}
            </div>
        );
    }
    return (
        <div className="flex flex-col gap-2 rounded-6 border border-border px-3 py-2" data-testid="autodelete-offer">
            <div className="text-12 text-secondary">{t("mc.branches.autoDeleteOffer")}</div>
            <div className="flex justify-end gap-2">
                <MoltenButton
                    variant="secondary"
                    type="button"
                    disabled={busy}
                    onClick={() => onAnswer(false)}
                    className="px-2 py-1"
                >
                    {t("mc.branches.notNow")}
                </MoltenButton>
                <MoltenButton
                    variant="primary"
                    type="button"
                    disabled={busy}
                    onClick={() => onAnswer(true)}
                    className="py-1"
                >
                    {busy ? <DominoLoader className="mr-1" /> : null}
                    {t("mc.branches.turnOn")}
                </MoltenButton>
            </div>
        </div>
    );
}

export function BranchCleanupButton({ dir, onCleaned }: { dir: string; onCleaned: () => void }) {
    const t = useT();
    const [open, setOpen] = useState(false);
    return (
        <>
            <MoltenButton
                variant="secondary"
                type="button"
                onClick={() => setOpen(true)}
                className="flex items-center gap-2 whitespace-nowrap"
            >
                <i className="fa fa-solid fa-broom text-11" />
                {t("mc.branches.title")}
            </MoltenButton>
            {open ? <BranchCleanupDialog dir={dir} onClose={() => setOpen(false)} onCleaned={onCleaned} /> : null}
        </>
    );
}
