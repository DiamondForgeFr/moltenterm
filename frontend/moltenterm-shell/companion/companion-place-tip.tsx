// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What a fact of the agent's place says in its popover (#3199): the whole path of a worktree, the commits of a branch as a
// small drawing, the verdict of the checks, the title of the pull request. The surface is the suite's interactive tip.

import { fireAndForget } from "@/util/util";
import { Check, Copy } from "lucide-react";
import { useT, useTCount } from "../i18n/i18n";
import { useCopiedFlash } from "../suite/use-copied-flash";
import { getHomeDir } from "../tab-identity-ui";
import { BlockTool } from "./companion-block";
import { homePath } from "./companion-files-model";
import { type BranchDetail, type CommitDot, commitDrawing, type PlaceDetail } from "./companion-place-model";

function CopyPlace({ text, label }: { text: string; label: string }) {
    const t = useT();
    const [copied, flashCopied] = useCopiedFlash();
    const copy = () =>
        fireAndForget(async () => {
            await navigator.clipboard.writeText(text);
            flashCopied();
        });
    return (
        <>
            <span className="sr-only" role="status">
                {copied ? t("mc.frame.copied") : ""}
            </span>
            <BlockTool label={label} icon={copied ? Check : Copy} onClick={copy} testId="companion-place-copy" />
        </>
    );
}

const DotRadius: Record<CommitDot["kind"], number> = { sent: 4, push: 5, pull: 5, dirty: 5, more: 1.5 };

// The line stops where commits are left out, so the small dots read as "and more".
function Dots({ dots, y }: { dots: CommitDot[]; y: number }) {
    const more = dots.filter((dot) => dot.kind === "more").map((dot) => dot.x);
    return (
        <>
            {more.length > 0 ? (
                <path className="mt-cplace-gap" d={`M${Math.min(...more) - 6} ${y}H${Math.max(...more) + 6}`} />
            ) : null}
            {dots.map((dot) => (
                <circle key={dot.x} cx={dot.x} cy={y} r={DotRadius[dot.kind]} data-commit={dot.kind} />
            ))}
        </>
    );
}

// Decorative: the words under it say the same.
function CommitLine({ branch }: { branch: BranchDetail }) {
    const drawing = commitDrawing(branch);
    if (drawing == null) {
        return null;
    }
    const { width, height, main, mainY, mainEnd, pull, pullY, pullFrom } = drawing;
    return (
        <svg className="mt-cplace-commits" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
            <path className="mt-cplace-trail" pathLength={1} d={`M6 ${mainY}H${mainEnd}`} />
            {pull.length > 0 ? (
                <path
                    className="mt-cplace-trail"
                    pathLength={1}
                    d={`M${pullFrom} ${mainY}C${pullFrom + 22} ${mainY} ${pullFrom + 14} ${pullY} ${pullFrom + 36} ${pullY}H270`}
                />
            ) : null}
            <Dots dots={main} y={mainY} />
            <Dots dots={pull} y={pullY} />
        </svg>
    );
}

function BranchBody({ branch }: { branch: BranchDetail }) {
    const t = useT();
    const tc = useTCount();
    const { tracked, ahead, behind, dirty } = branch;
    return (
        <div className="mt-cplace-pad">
            <div className="mt-cplace-top">
                <div className="mt-cplace-title">{branch.name}</div>
                <CopyPlace
                    text={branch.copy}
                    label={t(branch.copiesCommit ? "companion.place.copyCommit" : "companion.place.copyBranch")}
                />
            </div>
            {branch.detachedAt ? (
                <div className="mt-cplace-sub">{t("companion.place.detached", { sha: branch.detachedAt })}</div>
            ) : null}
            {behind > 0 ? <div className="mt-cplace-behind">{tc("companion.place.behind", behind)}</div> : null}
            <CommitLine branch={branch} />
            <div className="mt-cplace-words">
                {tracked ? <span>{t("companion.place.sent")}</span> : null}
                {ahead > 0 ? <span>{tc("companion.place.toPush", ahead)}</span> : null}
                {dirty ? <span data-dirty="">{t("companion.place.uncommitted")}</span> : null}
            </div>
        </div>
    );
}

function DetailBody({ detail }: { detail: PlaceDetail }) {
    const t = useT();
    switch (detail.kind) {
        case "worktree":
            return (
                <div className="mt-cplace-pad mt-cplace-top">
                    <div className="mt-cplace-grow">
                        <div className="mt-cplace-title" data-wrong={detail.missing ? "" : undefined}>
                            {t(detail.missing ? "companion.place.folderMissing" : "companion.place.folder")}
                        </div>
                        <div className="mt-cplace-sub">{homePath(detail.path, getHomeDir())}</div>
                        {detail.missing ? <div className="mt-cplace-sub">{t("companion.place.folderGone")}</div> : null}
                        {detail.outsideDir ? (
                            <div className="mt-cplace-sub" data-warning="">
                                {t("worktree.outside", { dir: homePath(detail.outsideDir, getHomeDir()) })}
                            </div>
                        ) : null}
                    </div>
                    <CopyPlace text={detail.path} label={t("companion.place.copyPath")} />
                </div>
            );
        case "branch":
            return <BranchBody branch={detail} />;
        case "ci": {
            const failed = detail.status === "failure";
            return (
                <>
                    <div className="mt-cplace-pad">
                        <div className="mt-cplace-title" data-wrong={failed ? "" : undefined}>
                            {t(`companion.place.checksTitle.${detail.status}`)}
                        </div>
                        {detail.sha ? (
                            <div className="mt-cplace-sub">{t("companion.place.onCommit", { sha: detail.sha })}</div>
                        ) : null}
                    </div>
                    <div className="mt-cplace-opens">
                        {t(failed ? "companion.place.openFailed" : "companion.place.openChecks")}
                    </div>
                </>
            );
        }
        case "pr": {
            const number = t(detail.draft ? "companion.place.prDraft" : "companion.place.prNumber", {
                number: detail.number,
            });
            return (
                <>
                    <div className="mt-cplace-pad">
                        <div className="mt-cplace-title">{detail.title || number}</div>
                        {detail.title ? <div className="mt-cplace-sub">{number}</div> : null}
                    </div>
                    <div className="mt-cplace-opens">{t("companion.place.openPr")}</div>
                </>
            );
        }
    }
}

// onEscape: the popover closes while the focus is on its button, which goes with it: the fact takes the focus back.
// A click stays here: React bubbles it through the portal to the dashboard and the block, which it did not land on.
export function PlaceTipBody({ detail, onEscape }: { detail: PlaceDetail; onEscape?: () => void }) {
    return (
        <div
            className="mt-cplace-tip"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
                if (e.key === "Escape") {
                    onEscape?.();
                }
            }}
        >
            <DetailBody detail={detail} />
        </div>
    );
}
