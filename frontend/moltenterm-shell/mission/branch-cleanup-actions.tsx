// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The two branches branch cleaning keeps until the developer decides (#2606), with the dialog's own parts: the row's
// action under it, and the confirmation that names what goes. A resource branch (images and mockups of a pull request or
// a ticket) is moved into pr-assets, its links rewritten; the branch of a pull request closed without a merge is deleted
// once its unmerged commits are named. wavesrv checks both again before it acts.

import { t, useT, useTCount } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { InlineConfirm } from "../suite/inline-confirm";
import { DominoLoader } from "../suite/suite";
import type { BranchPlan } from "./mission-client";
import { formatWhen } from "./time-format";

const ConfirmPanel = "my-1 ml-5.5";

// The folders of pr-assets a resource branch's files go to, as the confirmation names them: pr-assets/2389/.
export function tidyFolders(b: BranchPlan): string {
    return (b.resourcefolders ?? []).map((folder) => `pr-assets/${folder}`).join(", ");
}

// A resource branch can be moved only when a ticket or pull request names where each of its files goes.
export function canTidy(b: BranchPlan): boolean {
    return b.reason === "resources" && (b.resourcefolders?.length ?? 0) > 0;
}

export function canDiscard(b: BranchPlan): boolean {
    return b.reason === "closed-pr" && b.action === "keep";
}

// The ticket or pull request a resource branch serves, as the list shows it.
export function resourceReason(b: BranchPlan): string {
    const numbers = b.resourcefor ?? [];
    // A refusal names the reason without the plan's row (cleanErrorLines): nothing is known of its files then.
    if (!(b.resourcefiles > 0)) {
        return t("mc.branches.keep.resourcesAny");
    }
    if (numbers.length === 0) {
        return t("mc.branches.keep.resourcesNone");
    }
    if (numbers.length === 1 && b.resourcekind === "pr") {
        return t("mc.branches.keep.resourcesPr", { n: numbers[0] });
    }
    if (numbers.length === 1 && b.resourcekind === "ticket") {
        return t("mc.branches.keep.resourcesTicket", { n: numbers[0] });
    }
    return t("mc.branches.keep.resourcesOf", { numbers: numbers.map((n) => `#${n}`).join(", ") });
}

// The pull request a closed branch belonged to, and when it was closed without a merge.
export function closedPrReason(b: BranchPlan): string {
    if (!b.closedat || isNaN(new Date(b.closedat).getTime())) {
        return t("mc.branches.keep.closedPrUndated", { pr: b.pr });
    }
    return t("mc.branches.keep.closedPr", { pr: b.pr, date: formatWhen(b.closedat) });
}

// Under a resource branch's row: Move into pr-assets, then its confirmation, which says where the files go and what
// follows (the links rewritten, the branch deleted) before anything is changed.
export function ResourceBranchActions({
    branch,
    busy,
    confirming,
    setConfirming,
    onTidy,
}: {
    branch: BranchPlan;
    busy: boolean;
    confirming: boolean;
    setConfirming: (confirming: boolean) => void;
    onTidy: () => void;
}) {
    const t = useT();
    const tCount = useTCount();
    if (!canTidy(branch)) {
        return null;
    }
    if (confirming) {
        return (
            <InlineConfirm
                tone="danger"
                label={t("mc.branches.tidy.title", { branch: branch.name })}
                className={ConfirmPanel}
                data-testid="tidy-confirm"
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
                            onClick={onTidy}
                            className="flex items-center gap-1.5 py-1"
                        >
                            {busy ? <DominoLoader /> : <i className="fa fa-solid fa-box-archive text-11" />}
                            {t("mc.branches.tidy.button")}
                        </MoltenButton>
                    </>
                }
            >
                <div className="text-12 text-primary">
                    {tCount("mc.branches.tidy.confirm", branch.resourcefiles ?? 0, {
                        branch: branch.name,
                        folders: tidyFolders(branch),
                    })}
                </div>
            </InlineConfirm>
        );
    }
    return (
        <div className="mb-1 ml-5.5 flex flex-wrap items-center gap-1.5" data-testid="resource-branch-actions">
            <MoltenButton
                variant="secondary"
                type="button"
                disabled={busy}
                onClick={() => setConfirming(true)}
                className="px-2 py-1"
            >
                {t("mc.branches.tidy.action")}
            </MoltenButton>
        </div>
    );
}

// Under a closed pull request's branch: Delete, then its confirmation, which names the commits the trunk lacks (the
// newest ones), the ones after the pull request's last commit that its page does not keep, and says the page can
// restore the branch.
export function ClosedBranchActions({
    branch,
    busy,
    confirming,
    setConfirming,
    onDiscard,
}: {
    branch: BranchPlan;
    busy: boolean;
    confirming: boolean;
    setConfirming: (confirming: boolean) => void;
    onDiscard: () => void;
}) {
    const t = useT();
    const tCount = useTCount();
    if (!canDiscard(branch)) {
        return null;
    }
    if (confirming) {
        const commits = branch.commits ?? [];
        const count = branch.commitcount || commits.length || 1;
        return (
            <InlineConfirm
                tone="danger"
                label={t("mc.branches.discard.title", { branch: branch.name })}
                className={ConfirmPanel}
                data-testid="discard-confirm"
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
                            onClick={onDiscard}
                            className="flex items-center gap-1.5 py-1"
                        >
                            {busy ? <DominoLoader /> : <i className="fa fa-solid fa-trash-can text-11" />}
                            {t("mc.branches.discard.button")}
                        </MoltenButton>
                    </>
                }
            >
                <div className="text-12 text-primary">
                    {tCount("mc.branches.discard.confirm", count, { branch: branch.name, pr: branch.pr })}
                </div>
                <ul className="flex flex-col gap-0.5 text-12" data-testid="discard-commits">
                    {commits.map((commit) => (
                        <li key={commit.sha} className="flex items-baseline gap-2">
                            <code>{commit.sha}</code>
                            <span className="min-w-0 break-words text-secondary">{commit.subject}</span>
                        </li>
                    ))}
                    {count > commits.length ? (
                        <li className="text-muted">
                            {t("mc.branches.discard.more", { count: count - commits.length })}
                        </li>
                    ) : null}
                </ul>
                {branch.outsidepr > 0 ? (
                    <div className="text-12 text-primary" data-testid="discard-outside">
                        {tCount("mc.branches.discard.outside", branch.outsidepr)}
                    </div>
                ) : null}
                <div className="text-12 text-muted">{t("mc.branches.discard.restore", { pr: branch.pr })}</div>
            </InlineConfirm>
        );
    }
    return (
        <div className="mb-1 ml-5.5 flex flex-wrap items-center gap-1.5" data-testid="closed-branch-actions">
            <MoltenButton
                variant="secondary"
                type="button"
                disabled={busy}
                onClick={() => setConfirming(true)}
                className="px-2 py-1 text-danger"
            >
                {t("mc.branches.discard.action")}
            </MoltenButton>
        </div>
    );
}
