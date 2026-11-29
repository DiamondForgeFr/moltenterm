// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Reviews view's "Leftovers to clean up" group (#1088, FR-REV-022 AC14), right after Upcoming: a merged PR whose
// branch holds nothing new is no upcoming work, it is what the merge left (a worktree, an agent session, the branches).
// One quiet card per PR names each of them, the agent session with its state, and one Clean up removes them through
// the cleanup after a merge (FR-REV-013). What would lose something is confirmed first, by name. Since #1121 (AC15) a
// card may also be a closed PR whose content is in the base, and each part says why it is a leftover. In All projects
// (#2314) one group lists the leftovers of every project, each card marked with its project.

import { ContextMenuModel } from "@/app/store/contextmenu";
import { getApi } from "@/app/store/global";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { useEffect, useMemo } from "react";
import { AgentStates } from "../agent-state-store";
import { DialogFrame } from "../dialog-frame";
import { useT, useTCount } from "../i18n/i18n";
import { openWebLink } from "../open-web-link";
import { showPanel } from "../review/review-panels";
import { keptButtonLabel, lossLines, panelLines } from "../review/review-stepper";
import { MoltenButton } from "../suite/button";
import { DominoLoader } from "../suite/suite";
import { RailColours, SentenceClasses } from "./reviews-card";
import { LeftoverAsks, useLeftoverAsks } from "./reviews-leftover-asks";
import { heldByLiveOwner, unreachableOwner } from "./reviews-leftover-owner-model";
import { LeftoverConfirm, LeftoversModel, LeftoverState } from "./reviews-leftovers-client";
import {
    agentText,
    leftoverKey,
    leftoverParts,
    leftoverState,
    LeftoverTarget,
    leftoverTargets,
} from "./reviews-leftovers-model";
import type { ReviewsAnswer } from "./reviews-model";
import { ReviewsFolds, sectionOpen } from "./reviews-order-store";
import { SectionHeading } from "./reviews-section-heading";
import type { UpcomingAnswer, UpcomingLeftover } from "./reviews-upcoming-model";

const PartIcons: Record<string, string> = {
    worktree: "folder",
    review: "folder",
    agent: "terminal",
    local: "code-branch",
    copy: "code-branch",
    remote: "cloud",
};

type Target = LeftoverTarget;

// A leftover card of the group: its project's repository link, and in All projects the project's mark and name.
export type LeftoverItem = { target: Target; repoUrl: string; mark?: React.ReactNode; project?: string };

function prUrl(leftover: UpcomingLeftover, repoUrl: string): string {
    if (leftover.url) {
        return leftover.url;
    }
    return repoUrl ? `${repoUrl.replace(/\/$/, "")}/pull/${leftover.pr}` : "";
}

export function LeftoversSection({
    dir,
    reviews,
    upcoming,
    defaultOpen = true,
}: {
    dir: string;
    reviews: ReviewsAnswer;
    upcoming: UpcomingAnswer;
    defaultOpen?: boolean;
}) {
    const model = LeftoversModel.getInstance();
    const states = useAtomValue(AgentStates.getInstance().dataAtom);
    const cleanup = useAtomValue(model.statesAtom);
    const folds = useAtomValue(ReviewsFolds.getInstance().foldsAtom);
    const asks = useLeftoverAsks(dir);
    const targets: Target[] = useMemo(
        () =>
            leftoverTargets({
                dir,
                reviews,
                upcoming,
                states,
                cleanedAt: (leftover) => cleanup[leftoverKey(dir, leftover.pr)]?.cleanedAt ?? 0,
                asks,
            }),
        [upcoming, reviews, states, cleanup, dir, asks]
    );
    useLeftoverContinues(targets);
    const items = useMemo(() => targets.map((target) => ({ target, repoUrl: reviews?.url })), [targets, reviews?.url]);
    if (targets.length === 0 || !reviews?.repo) {
        return null;
    }
    return (
        <LeftoversView
            items={items}
            open={sectionOpen(folds, dir, "leftovers", defaultOpen)}
            onToggle={(open) => ReviewsFolds.getInstance().set("leftovers", open)}
        />
    );
}

// The owner removed the worktree this window asked it to (#1143): the rest of that cleanup goes now, as asked.
export function useLeftoverContinues(targets: Target[]) {
    useEffect(() => {
        const model = LeftoversModel.getInstance();
        for (const target of targets) {
            if (
                heldByLiveOwner(target.leftover) ||
                !LeftoverAsks.getInstance().takeContinue(target.dir, target.leftover.pr)
            ) {
                continue;
            }
            fireAndForget(() => model.cleanUp(target));
        }
    }, [targets]);
}

// The group's heading, cards and confirmations, whichever projects the cards come from.
export function LeftoversView({
    items,
    open,
    onToggle,
}: {
    items: LeftoverItem[];
    open: boolean;
    onToggle: (open: boolean) => void;
}) {
    const t = useT();
    const model = LeftoversModel.getInstance();
    const cleanup = useAtomValue(model.statesAtom);
    const all = useAtomValue(model.allAtom);
    const stateOf = (target: Target) => cleanup[leftoverKey(target.dir, target.leftover.pr)] ?? {};
    const targets = items.map((item) => item.target);
    const confirming = targets.find((x) => stateOf(x).confirm != null);
    const anyBusy = targets.some((x) => stateOf(x).busy);
    return (
        <section className="flex flex-col gap-2" aria-label={t("reviewsAgents.leftovers.title")}>
            <SectionHeading
                title={t("reviewsAgents.leftovers.title")}
                count={items.length}
                hint={t("reviewsAgents.leftovers.hint")}
                open={open}
                onToggle={() => onToggle(!open)}
                testId="reviews-leftovers-toggle"
            >
                {items.length > 1 ? (
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0 whitespace-nowrap"
                        disabled={anyBusy}
                        onClick={() => model.askAll(targets)}
                        data-testid="reviews-leftovers-all"
                    >
                        {t("reviewsAgents.leftovers.cleanAll")}
                    </MoltenButton>
                ) : null}
            </SectionHeading>
            {open ? (
                <div
                    className="overflow-clip rounded-4 border border-border [overflow-clip-margin:1px]"
                    role="list"
                    data-testid="reviews-leftovers"
                >
                    {items.map((item) => (
                        <LeftoverCard
                            key={`${item.target.dir}:${item.target.leftover.branch}`}
                            target={item.target}
                            state={stateOf(item.target)}
                            repoUrl={item.repoUrl}
                            mark={item.mark}
                        />
                    ))}
                </div>
            ) : null}
            {confirming != null ? (
                <ConfirmDialog target={confirming} confirm={stateOf(confirming).confirm} />
            ) : all != null ? (
                <AllDialog targets={all} projects={projectNames(items)} />
            ) : null}
        </section>
    );
}

// The project each leftover of the group belongs to, by directory and PR, for the confirmation that lists them.
function projectNames(items: LeftoverItem[]): Record<string, string> {
    const rtn: Record<string, string> = {};
    for (const item of items) {
        if (item.project) {
            rtn[leftoverKey(item.target.dir, item.target.leftover.pr)] = item.project;
        }
    }
    return rtn;
}

function LeftoverCard({
    target,
    state,
    repoUrl,
    mark,
}: {
    target: Target;
    state: LeftoverState;
    repoUrl: string;
    mark?: React.ReactNode;
}) {
    const t = useT();
    const { leftover, agents } = target;
    const model = LeftoversModel.getInstance();
    const parts = leftoverParts(t, leftover, agents);
    const url = prUrl(leftover, repoUrl);
    const panel = agents.find((a) => a.kind === "panel" && a.blockId);
    // A live lock no MoltenTerm terminal runs (#1143): nothing is unlocked by force, Go there shows where its process runs.
    const unreachable = unreachableOwner(leftover);
    const unreachableFolder = unreachable != null ? unreachable.folder || leftover.worktree : "";
    const openMenu = (e: React.MouseEvent) => {
        e.stopPropagation();
        const items: ContextMenuItem[] = [];
        if (url) {
            items.push({
                label: t("reviewsAgents.leftovers.openPr"),
                click: () => fireAndForget(() => openWebLink(url)),
            });
        }
        if (panel != null) {
            items.push({
                label: t("reviewsAgents.leftovers.showSession", { name: panel.name || t("reviews.card.anAgent") }),
                click: () => fireAndForget(() => showPanel(panel.blockId)),
            });
        }
        const folder = leftover.worktree || leftover.reviewtree;
        if (folder) {
            items.push({
                label: t("review.validate.showFolder"),
                click: () => getApi().openNativePath(folder),
            });
        }
        if (items.length === 0) {
            return;
        }
        ContextMenuModel.getInstance().showContextMenu(items, e);
    };
    return (
        <div
            role="listitem"
            data-branch={leftover.branch}
            data-tone="wait"
            className="relative flex flex-col gap-1 border-b border-border py-2.5 pr-3 pl-[15px] last:border-b-0"
            data-testid="reviews-leftover"
        >
            <span className="absolute inset-y-0 left-0 w-[3px]" style={{ background: RailColours.wait }} aria-hidden />
            <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex min-w-0 items-center gap-1.5 text-13 leading-5 font-medium">
                        <span className="shrink-0 text-muted">#{leftover.pr}</span>
                        {mark}
                        <span className="min-w-0 truncate" data-tip={leftover.branch}>
                            {leftover.title || leftover.branch}
                        </span>
                    </div>
                    <div
                        className={cn("text-12 leading-4 font-medium", SentenceClasses.wait)}
                        data-testid="reviews-leftover-state"
                    >
                        {leftoverState(t, leftover)}
                    </div>
                    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-11 leading-4 text-muted">
                        {parts.map((part, i) => (
                            <li
                                key={`${part.kind}-${i}`}
                                className="flex min-w-0 items-center gap-1"
                                data-tip={part.title}
                                data-testid={`reviews-leftover-part-${part.kind}`}
                            >
                                <i className={cn("fa fa-solid text-10", `fa-${PartIcons[part.kind]}`)} aria-hidden />
                                <span className="min-w-0 truncate">{part.text}</span>
                            </li>
                        ))}
                    </ul>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                    {unreachableFolder ? (
                        <MoltenButton
                            variant="secondary"
                            type="button"
                            className="flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0 whitespace-nowrap"
                            data-tip={t("reviewsAgents.leftovers.owner.goToFolder")}
                            onClick={() => getApi().openNativePath(unreachableFolder)}
                            data-testid="reviews-leftover-goto"
                        >
                            {t("reviewsAgents.goTo")}
                        </MoltenButton>
                    ) : null}
                    <MoltenButton
                        variant="primary"
                        type="button"
                        className="flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0"
                        disabled={state.busy}
                        onClick={() => fireAndForget(() => model.cleanUp(target))}
                        data-testid="reviews-leftover-clean"
                    >
                        {state.busy ? <DominoLoader className="mr-1.5" /> : null}
                        {state.busy ? t("reviewsAgents.leftovers.cleaning") : t("reviewsAgents.leftovers.clean")}
                    </MoltenButton>
                    <MoltenButton
                        variant="icon"
                        type="button"
                        onClick={openMenu}
                        aria-haspopup="menu"
                        aria-label={t("reviewsAgents.leftovers.moreTitle", { number: leftover.pr })}
                        data-tip={t("reviews.card.more")}
                        className="h-[26px] w-[26px]"
                        data-testid="reviews-leftover-more"
                    >
                        <i className="fa fa-solid fa-ellipsis text-12" aria-hidden />
                    </MoltenButton>
                </div>
            </div>
            {state.error ? (
                <div className="text-11 text-danger" data-testid="reviews-leftover-error">
                    {t("reviewsAgents.leftovers.failed", { error: state.error })}
                </div>
            ) : null}
            {(state.notes ?? []).map((note, i) => (
                <div key={i} className="text-11 text-secondary" data-testid="reviews-leftover-note">
                    {note}
                </div>
            ))}
        </div>
    );
}

// ConfirmDialog names what Clean up would lose before anything goes: the agents still at work, or what wavesrv kept
// the worktree for (uncommitted files, commits not in the PR, panels open in it).
function ConfirmDialog({ target, confirm }: { target: Target; confirm: LeftoverConfirm }) {
    const t = useT();
    const model = LeftoversModel.getInstance();
    const { leftover } = target;
    const cancel = () => model.cancel(target.dir, leftover.pr);
    const lines =
        confirm.kind === "busy"
            ? confirm.agents.map((a) => agentText(t, a))
            : [...panelLines(t, confirm.step.panels), ...lossLines(t, confirm.step.loss)];
    const label =
        confirm.kind === "busy" ? t("reviewsAgents.leftovers.confirm.stopAndClean") : keptButtonLabel(t, confirm.step);
    return (
        <DialogFrame
            role="reviews-leftover-confirm"
            title={t("reviewsAgents.leftovers.confirm.title", { number: leftover.pr })}
            subtitle={
                confirm.kind === "busy"
                    ? t("reviewsAgents.leftovers.confirm.busy", { branch: leftover.branch })
                    : t("reviewsAgents.leftovers.confirm.kept", { path: confirm.step.path ?? leftover.worktree ?? "" })
            }
            subtitleWraps
            onEscape={cancel}
            suite
            buttons={
                <>
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0 whitespace-nowrap"
                        onClick={cancel}
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        variant="destructive"
                        type="button"
                        className="flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0"
                        onClick={() => fireAndForget(() => model.confirm(target))}
                        data-testid="reviews-leftover-confirm"
                    >
                        {label}
                    </MoltenButton>
                </>
            }
        >
            <ul
                className="flex list-disc flex-col gap-1 pt-3 pl-5 text-12 text-secondary"
                data-testid="reviews-leftover-lose"
            >
                {lines.map((line, i) => (
                    <li key={i}>{line}</li>
                ))}
            </ul>
        </DialogFrame>
    );
}

// AllDialog: Clean up all's one confirmation, listing every leftover and what goes with it.
function AllDialog({ targets, projects }: { targets: Target[]; projects: Record<string, string> }) {
    const t = useT();
    const tCount = useTCount();
    const model = LeftoversModel.getInstance();
    return (
        <DialogFrame
            role="reviews-leftovers-all"
            title={t("reviewsAgents.leftovers.all.title")}
            subtitle={t("reviewsAgents.leftovers.all.subtitle")}
            subtitleWraps
            onEscape={() => model.cancelAll()}
            suite
            buttons={
                <>
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className="flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0 whitespace-nowrap"
                        onClick={() => model.cancelAll()}
                    >
                        {t("common.cancel")}
                    </MoltenButton>
                    <MoltenButton
                        variant="destructive"
                        type="button"
                        className="flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0"
                        onClick={() => fireAndForget(() => model.confirmAll())}
                        data-testid="reviews-leftovers-all-confirm"
                    >
                        {tCount("reviewsAgents.leftovers.all.button", targets.length)}
                    </MoltenButton>
                </>
            }
        >
            <ul className="flex flex-col gap-2 pt-3 text-12" data-testid="reviews-leftovers-all-list">
                {targets.map((target) => (
                    <li key={`${target.dir}:${target.leftover.branch}`} className="flex flex-col gap-0.5">
                        <span className="font-medium text-primary">
                            #{target.leftover.pr} {target.leftover.title || target.leftover.branch}
                            {projects[leftoverKey(target.dir, target.leftover.pr)] ? (
                                <span className="font-normal text-muted">
                                    {" "}
                                    · {projects[leftoverKey(target.dir, target.leftover.pr)]}
                                </span>
                            ) : null}
                        </span>
                        <span className="text-11 text-secondary">
                            {leftoverParts(t, target.leftover, target.agents)
                                .map((p) => p.text)
                                .join(" · ")}
                        </span>
                    </li>
                ))}
            </ul>
        </DialogFrame>
    );
}
