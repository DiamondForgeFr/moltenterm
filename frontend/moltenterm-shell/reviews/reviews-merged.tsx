// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Reviews view's Recently merged section (#843), last in the panel: a merged PR leaves the review list, and this
// says it merged, when and where it ships. The PRs are grouped by the version that ships them (#1061, FR-REV-027 AC6
// to AC8): the next version first, then each tag, each group linking to the merged history on that version (#960,
// FR-REV-030). One compact row per PR: ticket, title, agent and model, a mark when notes are kept on it, age; a click
// or Enter opens its details under it. Its heading line opens the whole merged history (#1070).

import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { History } from "lucide-react";
import { lazy, Suspense, useMemo, useState } from "react";
import { modelDisplayName } from "../companion/companion-proportion";
import { TFunction, useT, useTCount } from "../i18n/i18n";
import { openWebLink } from "../open-web-link";
import { useReviewNotes } from "../review/review-notes";
import { BarTool } from "../suite/bar-tool";
import { MoltenButton } from "../suite/button";
import { EmptyLine } from "../suite/empty-line";
import { PanelToolbar } from "../suite/panel-toolbar";
import { BlockRows } from "../suite/suite";
import { suiteIcon } from "../suite/suite-icons";
import { ago, when } from "../time-format";
import { LaunchBackButton } from "./reviews-launch";
import { ticketLinkUrl } from "./reviews-links-model";
import { MergedDays, MergedOpenPref, notesByPr, ReviewMergedPr } from "./reviews-merged-model";
import { mergedByQueueText, mergeKey, ReviewsMerges } from "./reviews-merges";
import type { ReviewsAnswer } from "./reviews-model";
import { NumberLink } from "./reviews-number-link";
import { ReviewsSection } from "./reviews-section";
import { MergedGroup, MergedGroupRows, mergedGroups, mergedTitle, mergedWho } from "./reviews-sections-model";
import { mergedSummary } from "./reviews-summary";

// The merged history (#960) loads on its first opening: most views never open it.
export const MergedHistoryWindow = lazy(() =>
    import("./merged-history-window").then((m) => ({ default: m.MergedHistoryWindow }))
);

export function MergedSection({
    answer,
    onShowNotes,
    defaultOpen = true,
}: {
    answer: ReviewsAnswer;
    onShowNotes: (filter: string) => void;
    // Folded by default when the panel's content is longer than the panel (#1061), until the developer chooses.
    defaultOpen?: boolean;
}) {
    const t = useT();
    const tCount = useTCount();
    const pref = MergedOpenPref.getInstance();
    const chosen = useAtomValue(pref.openAtom);
    const open = chosen ?? defaultOpen;
    const { notes } = useReviewNotes(answer.repo);
    const noteCounts = useMemo(() => notesByPr(notes?.notes), [notes]);
    const merged = answer.merged ?? [];
    const groups = useMemo(() => mergedGroups(merged), [merged]);
    // The history dialog, and the version it opens on ("" for All).
    const [history, setHistory] = useState<string>(null);
    const [shown, setShown] = useState<number>(null);
    return (
        <>
            <ReviewsSection
                icon={suiteIcon("merged")}
                title={t("reviews.merged.title")}
                count={merged.length}
                summary={mergedSummary({ t, tc: tCount }, merged, MergedDays, Date.now())}
                open={open}
                onToggle={() => pref.set(!open)}
                testId="reviews-merged-toggle"
                data-testid="reviews-merged"
                actions={
                    // On the line, folded or not (#1070): a link under the list went unseen.
                    <BarTool
                        label={t("reviews.merged.all")}
                        tip={t("reviews.merged.allTitle", { target: answer.target })}
                        icon={History}
                        text={t("reviews.merged.all")}
                        onClick={() => setHistory("")}
                        onKeyDown={(e) => e.stopPropagation()}
                        testId="reviews-merged-all"
                    />
                }
            >
                {open && answer.mergederror ? (
                    <p className="text-11 text-muted" data-tip={answer.mergederror}>
                        {t("reviews.merged.error")}
                    </p>
                ) : null}
                {!open ? null : merged.length === 0 ? (
                    answer.mergederror ? null : (
                        <BlockRows>
                            <EmptyLine as="p" pad="block" loose data-testid="reviews-merged-empty">
                                {t("reviews.merged.none", { target: answer.target, days: MergedDays })}
                            </EmptyLine>
                        </BlockRows>
                    )
                ) : (
                    groups.map((group) => (
                        <MergedGroupView
                            key={group.key}
                            group={group}
                            dir={answer.dir}
                            trunk={answer.target}
                            noteCounts={noteCounts}
                            open={shown}
                            onToggle={(n) => setShown(shown === n ? null : n)}
                            onShowNotes={onShowNotes}
                            onHistory={() => setHistory(group.key)}
                        />
                    ))
                )}
            </ReviewsSection>
            {history != null ? (
                <Suspense fallback={null}>
                    <MergedHistoryWindow
                        dir={answer.dir}
                        repo={answer.repo}
                        target={answer.target}
                        initial={history}
                        onClose={() => setHistory(null)}
                        onShowNotes={onShowNotes}
                    />
                </Suspense>
            ) : null}
        </>
    );
}

function groupTitle(t: TFunction, group: MergedGroup): string {
    switch (group.kind) {
        case "next":
            return t("reviews.merged.group.next");
        case "tag":
            return t("reviews.merged.group.tag", { tag: group.tag });
    }
    return t("reviews.merged.group.unknown");
}

// A version's merged pull requests of one project. In All projects (#2314) the header carries the project's mark: the
// version, the history it links to and the rows' actions all belong to that project.
export function MergedGroupView({
    group,
    dir,
    trunk,
    noteCounts,
    open,
    onToggle,
    onShowNotes,
    onHistory,
    mark,
}: {
    group: MergedGroup;
    dir: string;
    trunk: string;
    noteCounts: Record<number, number>;
    open: number;
    onToggle: (number: number) => void;
    onShowNotes: (filter: string) => void;
    onHistory: () => void;
    mark?: React.ReactNode;
}) {
    const t = useT();
    const tCount = useTCount();
    const rows = group.prs.slice(0, MergedGroupRows);
    const more = group.prs.length - rows.length;
    const link =
        group.kind === "next"
            ? t("reviews.merged.group.prepare")
            : group.kind === "tag"
              ? t("reviews.merged.group.notes")
              : "";
    const stopKeys = (e: React.KeyboardEvent) => e.stopPropagation();
    return (
        <BlockRows
            role="group"
            aria-label={groupTitle(t, group)}
            data-testid="reviews-merged-group"
            data-group={group.key}
        >
            <PanelToolbar tone="well" density="tight" size="meta" className="border-b-0 leading-4">
                {mark}
                <b className="min-w-0 truncate font-semibold text-secondary">{groupTitle(t, group)}</b>
                <span className="shrink-0 text-muted tabular-nums">{group.prs.length}</span>
                <span className="flex-1" />
                {link ? (
                    <MoltenButton
                        variant="link"
                        tone="accent"
                        size="sm"
                        type="button"
                        onClick={onHistory}
                        onKeyDown={stopKeys}
                        className="shrink-0 leading-4 font-normal"
                        data-tip={t("reviews.merged.group.historyTitle")}
                        data-testid="reviews-merged-group-link"
                    >
                        {link}
                    </MoltenButton>
                ) : null}
            </PanelToolbar>
            {rows.map((pr) => (
                <MergedRow
                    key={pr.number}
                    dir={dir}
                    trunk={trunk}
                    pr={pr}
                    notes={noteCounts[pr.number] ?? 0}
                    open={open === pr.number}
                    onToggle={() => onToggle(pr.number)}
                    onShowNotes={() => onShowNotes(`#${pr.number}`)}
                />
            ))}
            {more > 0 ? (
                <PanelToolbar density="tight" size="meta" className="border-b-0 leading-4 text-muted">
                    <span>{tCount("reviews.merged.more", more)}</span>
                    <span className="flex-1" />
                    <MoltenButton
                        variant="link"
                        tone="accent"
                        size="sm"
                        type="button"
                        onClick={onHistory}
                        onKeyDown={stopKeys}
                        className="shrink-0 leading-4 font-normal"
                        data-testid="reviews-merged-show-all"
                    >
                        {t("reviews.merged.showAll")}
                    </MoltenButton>
                </PanelToolbar>
            ) : null}
        </BlockRows>
    );
}

function MergedRow({
    dir,
    trunk,
    pr,
    notes,
    open,
    onToggle,
    onShowNotes,
}: {
    dir: string;
    trunk: string;
    pr: ReviewMergedPr;
    notes: number;
    open: boolean;
    onToggle: () => void;
    onShowNotes: () => void;
}) {
    const t = useT();
    const local = useAtomValue(ReviewsMerges.getInstance().mergesAtom)[mergeKey(dir, pr.number)];
    const who = mergedWho(pr, modelDisplayName);
    const title = mergedTitle(pr);
    const whoText = [
        mergedByQueueText(local?.byqueue),
        who.agent
            ? [who.agent, who.model].filter(Boolean).join(" · ")
            : who.you && !local?.byqueue
              ? t("reviews.merged.you")
              : "",
        who.author ? t("reviews.merged.by", { name: who.author }) : "",
        who.reviewer ? t("reviews.signature.reviewedBy", { name: who.reviewer }) : "",
    ]
        .filter(Boolean)
        .join(" · ");
    const sig = pr.agents?.[0];
    const num = pr.ticket ? pr.ticket : pr.number;
    return (
        <>
            <div
                role="listitem"
                tabIndex={0}
                data-merged-pr={pr.number}
                aria-expanded={open}
                aria-label={t("reviews.merged.rowAria", { number: num, title })}
                onClick={onToggle}
                onKeyDown={(e) => {
                    // The list's keys walk and open the review rows: a merged row's are its own.
                    e.stopPropagation();
                    if (e.key !== "Enter" || e.target !== e.currentTarget) {
                        return;
                    }
                    e.preventDefault();
                    onToggle();
                }}
                className={cn(
                    "flex min-w-0 cursor-pointer items-center gap-2 px-4 py-1.5 text-12 leading-5 outline-none hover:bg-hover focus-visible:bg-hover",
                    open && "bg-hover/60"
                )}
                data-testid="reviews-merged-row"
            >
                <NumberLink
                    kind={pr.ticket ? "ticket" : "pr"}
                    number={num}
                    url={pr.ticket ? ticketLinkUrl(pr.ticket, "", pr.url) : pr.url}
                    className="shrink-0 text-muted tabular-nums"
                    testId="reviews-merged-number"
                >
                    #{num}
                </NumberLink>
                <span className="min-w-0 flex-1 truncate" data-tip={title}>
                    {title}
                </span>
                {whoText ? (
                    <span className="max-w-[40%] shrink-0 truncate text-11 text-muted" data-testid="reviews-merged-who">
                        {whoText}
                    </span>
                ) : null}
                <span className="flex w-4 shrink-0 justify-center">
                    {notes > 0 ? (
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                onShowNotes();
                            }}
                            className="cursor-pointer text-11 text-accent hover:brightness-125"
                            data-tip={
                                notes === 1 ? t("reviews.merged.notesOne") : t("reviews.merged.notes", { count: notes })
                            }
                            aria-label={t("reviews.merged.notesTitle", { number: pr.number })}
                            data-testid="reviews-merged-notes"
                        >
                            ✎
                        </button>
                    ) : null}
                </span>
                <span
                    className="w-10 shrink-0 text-right text-11 text-muted tabular-nums"
                    data-tip={t("reviews.merged.mergedAtTitle", { when: when(pr.mergedat) })}
                    data-testid="reviews-merged-when"
                >
                    {ago(pr.mergedat, Date.now(), "short")}
                </span>
            </div>
            {open ? (
                <PanelToolbar
                    layout="wrap"
                    tone="well"
                    size="meta"
                    className="border-b-0 pl-8 leading-4 text-muted"
                    data-testid="reviews-merged-detail"
                >
                    <MoltenButton
                        variant="link"
                        tone="accent"
                        size="sm"
                        type="button"
                        onClick={() => fireAndForget(() => openWebLink(pr.url))}
                        className="shrink-0 leading-4 font-normal"
                        data-tip={t("reviews.merged.openTitle", { number: pr.number })}
                    >
                        {t("reviews.merged.prLink", { number: pr.number })}
                    </MoltenButton>
                    <code className="min-w-0 truncate">{pr.branch}</code>
                    {sig?.agent || sig?.effort ? (
                        <span>{[sig.agent, sig.effort].filter(Boolean).join(" · ")}</span>
                    ) : null}
                    <span>{t("reviews.merged.mergedAt", { when: when(pr.mergedat) })}</span>
                    {notes > 0 ? (
                        <MoltenButton
                            variant="link"
                            tone="accent"
                            size="sm"
                            type="button"
                            onClick={onShowNotes}
                            className="shrink-0 leading-4 font-normal"
                        >
                            {notes === 1 ? t("reviews.merged.notesOne") : t("reviews.merged.notes", { count: notes })}
                        </MoltenButton>
                    ) : null}
                    <LaunchBackButton dir={dir} number={pr.number} trunk={trunk} />
                </PanelToolbar>
            ) : null}
        </>
    );
}
