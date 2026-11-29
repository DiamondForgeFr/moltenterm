// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Reviews view's Upcoming section (#712, FR-REV-022 AC1 and AC11), after the PR sections: the ticket branches with
// commits and no PR yet. Each is a card like a PR's (#1061): a rail and a state sentence (an agent waits for you, an
// agent is on it, nobody on it), one action (Answer, Go there, Open the ticket) and a "…" menu holding Launch. What
// waits for the developer comes first; branches whose agents run inside one session are grouped under it, with one
// Go there. A branch leaves as soon as its PR is listed. A merged PR's branch holding nothing new is not upcoming: it
// shows under the leftovers right after (#1088, reviews-leftovers.tsx).

import { ContextMenuModel } from "@/app/store/contextmenu";
import { globalStore } from "@/app/store/jotaiStore";
import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { agentFactsLine } from "../agent-facts";
import { AgentStates } from "../agent-state-store";
import { TFunction, useT, useTCount } from "../i18n/i18n";
import { errorPhrase, useWordPhrase, type Phrase } from "../i18n/phrase";
import { serverText } from "../i18n/server-text";
import { openWebLink } from "../open-web-link";
import { resumeUpcoming } from "../review/review-client";
import { showPanel } from "../review/review-panels";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { DominoLoader } from "../suite/suite";
import { duration } from "../time-format";
import { AgentBar, useMinuteNow } from "./reviews-agent-bar";
import { RailColours, SentenceClasses, ToneMarks } from "./reviews-card";
import type { CardTone } from "./reviews-card-model";
import { LaunchCardActions } from "./reviews-launch";
import { LaunchModel } from "./reviews-launch-client";
import { launchTargetOfBranch } from "./reviews-launch-model";
import type { ReviewsAnswer } from "./reviews-model";
import { NumberLink } from "./reviews-number-link";
import { ReviewsFolds, sectionOpen } from "./reviews-order-store";
import { branchOwner, inScope, type ScopeNames } from "./reviews-owners-model";
import { SectionHeading } from "./reviews-section-heading";
import { upcomingEntries, UpcomingEntry, UpcomingItem, upcomingWaitingCount } from "./reviews-sections-model";
import { ReviewsModel } from "./reviews-store";
import { useUpcomingAnswer, useUpcomingWatch } from "./reviews-upcoming-client";
import {
    afterPrText,
    AgentBarFacts,
    agentFacts,
    aheadText,
    boardStatusText,
    branchAgent,
    stoppedWithoutPr,
    UpcomingBranch,
    upcomingFocusBranch,
    UpcomingFocusMarkMs,
    upcomingResumeOutcome,
    upcomingRows,
} from "./reviews-upcoming-model";

// Loaded on demand: the leftovers only show once a PR has merged, so their code stays out of the JS every tab view
// loads up front (NFR-PERF-003, bundle.initialJsMB).
const LeftoversSection = lazy(() => import("./reviews-leftovers").then((m) => ({ default: m.LeftoversSection })));

function ticketUrl(branch: UpcomingBranch, repoUrl: string): string {
    if (branch.url) {
        return branch.url;
    }
    return repoUrl && branch.ticket > 0 ? `${repoUrl.replace(/\/$/, "")}/issues/${branch.ticket}` : "";
}

function stop(e: React.SyntheticEvent) {
    e.stopPropagation();
}

// The menu under its button, whether clicked or pressed from the keyboard.
function showMenu(e: React.MouseEvent, items: ContextMenuItem[]) {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const anchored = {
        clientX: rect.left,
        clientY: rect.bottom,
        target: e.currentTarget,
        altKey: e.altKey,
        type: e.type,
        detail: e.detail,
        stopPropagation: () => e.stopPropagation(),
        preventDefault: () => e.preventDefault(),
    } as unknown as React.MouseEvent;
    ContextMenuModel.getInstance().showContextMenu(items, anchored);
}

// The terminal an agent's Go there shows: its own panel, or its parent session's.
function agentPanel(agent: AgentBarFacts): string {
    if (agent == null) {
        return "";
    }
    return agent.kind === "panel" || agent.signed ? (agent.blockId ?? "") : (agent.parentBlockId ?? "");
}

export function UpcomingSection({
    dir,
    reviews,
    defaultOpen = true,
    names = null,
}: {
    dir: string;
    reviews: ReviewsAnswer;
    // The view's filter (FR-REV-034): only the tickets whose branch belongs to a followed agent; null shows them all.
    names?: ScopeNames;
    // Folded by default when the panel's content is longer than the panel (#1061), unless an agent here waits.
    defaultOpen?: boolean;
}) {
    useUpcomingWatch(dir, reviews);
    const upcoming = useUpcomingAnswer(dir);
    const states = useAtomValue(AgentStates.getInstance().dataAtom);
    const folds = useAtomValue(ReviewsFolds.getInstance().foldsAtom);
    const rows = useMemo(
        () => upcomingRows(upcoming, reviews).filter((b) => inScope(branchOwner(upcoming, b.branch), names)),
        [upcoming, reviews, names]
    );
    const entries = useMemo(
        () =>
            upcomingEntries(
                rows,
                (branch) => branchAgent(upcoming, states, branch),
                (blockId) => states?.states?.[blockId]?.state === "waiting"
            ),
        [rows, upcoming, states]
    );
    const waiting = upcomingWaitingCount(entries);
    const open = sectionOpen(folds, dir, "upcoming", defaultOpen || waiting > 0);
    const setOpen = (value: boolean) => ReviewsFolds.getInstance().set("upcoming", value);
    const cards = useMemo(
        () => entries.map((entry) => ({ entry, dir, repoUrl: reviews?.url, base: upcoming?.target })),
        [entries, dir, reviews?.url, upcoming?.target]
    );
    const model = ReviewsModel.getInstance();
    const focus = useAtomValue(model.focusAtom);
    const [marked, setMarked] = useState<string>(null);
    const listRef = useRef<HTMLDivElement>(null);
    // A future PR's entry asked by another surface (the browser's test context, #962): brought into sight and marked.
    useEffect(() => {
        const branch = upcomingFocusBranch(focus, dir, rows);
        if (branch == null) {
            return;
        }
        globalStore.set(model.focusAtom, null);
        setOpen(true);
        setMarked(branch);
    }, [focus, dir, rows, model]);
    useEffect(() => {
        if (marked == null) {
            return;
        }
        const timer = setTimeout(() => setMarked(null), UpcomingFocusMarkMs);
        return () => clearTimeout(timer);
    }, [marked]);
    useEffect(() => {
        if (marked == null || !open) {
            return;
        }
        for (const row of listRef.current?.querySelectorAll<HTMLElement>("[data-branch]") ?? []) {
            if (row.dataset.branch === marked) {
                row.scrollIntoView?.({ block: "nearest" });
                row.focus();
            }
        }
    }, [marked, open, rows]);
    return (
        <>
            <UpcomingView
                cards={cards}
                count={upcoming == null ? "" : rows.length}
                ready={upcoming != null}
                waiting={waiting}
                open={open}
                onToggle={() => setOpen(!open)}
                marked={marked}
                listRef={listRef}
                emptyTitle={serverText(upcoming?.errortext, upcoming?.error)}
                ticketsError={!!upcoming?.ticketserror}
                ticketsErrorTitle={upcoming?.ticketserror}
            />
            <Suspense fallback={null}>
                <LeftoversSection dir={dir} reviews={reviews} upcoming={upcoming} defaultOpen={defaultOpen} />
            </Suspense>
        </>
    );
}

// One card of the section: an entry, the project it belongs to and what its actions act on. In All projects (#2314) the
// card also carries its project's mark.
export type UpcomingCard = {
    entry: UpcomingEntry;
    dir: string;
    repoUrl: string;
    base: string;
    mark?: React.ReactNode;
};

// The section's heading, empty text and cards, whichever projects the cards come from.
export function UpcomingView({
    cards,
    count,
    ready,
    waiting,
    open,
    onToggle,
    marked,
    listRef,
    emptyTitle,
    ticketsError,
    ticketsErrorTitle,
}: {
    cards: UpcomingCard[];
    count: number | "";
    // Whether every answer the section waits for is in: before, it shows no empty text.
    ready: boolean;
    waiting: number;
    open: boolean;
    onToggle: () => void;
    marked?: string;
    listRef?: React.RefObject<HTMLDivElement>;
    emptyTitle?: string;
    ticketsError?: boolean;
    ticketsErrorTitle?: string;
}) {
    const t = useT();
    const tCount = useTCount();
    return (
        <section className="flex flex-col gap-2" aria-label={t("reviewsAgents.upcoming.title")}>
            <SectionHeading
                title={t("reviewsAgents.upcoming.title")}
                count={count}
                hint={waiting > 0 ? tCount("reviewsAgents.upcoming.waitingHint", waiting) : undefined}
                open={open}
                onToggle={onToggle}
                testId="reviews-upcoming-toggle"
            />
            {!open || !ready ? null : cards.length === 0 ? (
                <p
                    className="rounded-4 border border-border px-3 py-3 text-13 leading-5 text-muted"
                    data-testid="reviews-upcoming-empty"
                    data-tip={emptyTitle || undefined}
                >
                    {t("reviewsAgents.upcoming.none")}
                </p>
            ) : (
                <div
                    ref={listRef}
                    className="overflow-clip rounded-4 border border-border [overflow-clip-margin:1px]"
                    role="list"
                    data-testid="reviews-upcoming"
                >
                    {cards.map((card) =>
                        card.entry.kind === "session" ? (
                            <SessionCard
                                key={`${card.dir}:${card.entry.key}`}
                                dir={card.dir}
                                entry={card.entry}
                                repoUrl={card.repoUrl}
                                base={card.base}
                                marked={marked}
                                mark={card.mark}
                            />
                        ) : (
                            <UpcomingRow
                                key={`${card.dir}:${card.entry.key}`}
                                dir={card.dir}
                                item={card.entry.item}
                                repoUrl={card.repoUrl}
                                base={card.base}
                                marked={marked === card.entry.item.branch.branch}
                                mark={card.mark}
                            />
                        )
                    )}
                </div>
            )}
            {open && ticketsError ? (
                <div className="text-11 text-muted" data-tip={ticketsErrorTitle}>
                    {t("reviewsAgents.upcoming.ticketsError")}
                </div>
            ) : null}
        </section>
    );
}

type UpcomingState = { tone: CardTone; sentence: string; why?: string; saysStatus?: boolean; saysAhead?: boolean };

// Resume (#2270): the stopped sub-agent's lead is asked to continue it; the answer is the card's line.
async function askResume(dir: string, branch: UpcomingBranch, base: string): Promise<Phrase> {
    try {
        const result = await resumeUpcoming({
            dir,
            branch: branch.branch,
            ticket: branch.ticket > 0 ? branch.ticket : undefined,
            title: branch.title || undefined,
            ahead: branch.ahead || undefined,
            base: base || undefined,
        });
        return upcomingResumeOutcome(result);
    } catch (e) {
        return upcomingResumeOutcome(null, errorPhrase(e));
    }
}

// useResume: the card's Resume, run once at a time, and the line it left.
function useResume(dir: string, base: string) {
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<Phrase>(null);
    const run = (branch: UpcomingBranch) => {
        if (busy) {
            return;
        }
        setBusy(true);
        fireAndForget(async () => {
            const outcome = await askResume(dir, branch, base);
            setNote(outcome);
            setBusy(false);
        });
    };
    return { busy, note, run };
}

// An upcoming branch's state: an agent waiting for you, an agent on it (or done, idle), its delegated agent stopped
// without a PR (#2270), or nobody on it.
export function upcomingState(t: TFunction, branch: UpcomingBranch, agent: AgentBarFacts): UpcomingState {
    if (stoppedWithoutPr(agent)) {
        return {
            tone: "wait",
            sentence: t("reviewsAgents.upcoming.state.stopped"),
            why: aheadText(t, branch.ahead),
            saysStatus: true,
            saysAhead: true,
        };
    }
    if (agent == null) {
        const why = [
            branch.status ? boardStatusText(t, branch.status) : "",
            branch.remote ? t("reviewsAgents.upcoming.remote") : "",
        ]
            .filter(Boolean)
            .join(", ");
        return { tone: "wait", sentence: t("reviewsAgents.upcoming.state.nobody"), why, saysStatus: true };
    }
    if (agent.kind === "background" && agent.signed && agent.name) {
        return { tone: "agent", sentence: t("reviewsAgents.upcoming.state.signed", { name: agent.name }) };
    }
    if (agent.kind === "background") {
        return agent.parentName
            ? { tone: "agent", sentence: t("reviewsAgents.upcoming.state.subagent", { name: agent.parentName }) }
            : { tone: "agent", sentence: t("reviewsAgents.upcoming.state.background") };
    }
    if (agent.kind === "subagent") {
        const name = agent.parentName || t("reviewsAgents.subagent.name");
        return agent.state === "done"
            ? { tone: "wait", sentence: t("reviewsAgents.upcoming.state.subagentDone", { name }) }
            : { tone: "agent", sentence: t("reviewsAgents.upcoming.state.subagent", { name }) };
    }
    switch (agent.state) {
        case "waiting":
            return { tone: "you", sentence: t("reviews.card.state.agentWaiting", { name: agent.name }) };
        case "working":
            return { tone: "agent", sentence: t("reviews.card.state.agentWorking", { name: agent.name }) };
        case "done":
            return { tone: "wait", sentence: t("reviewsAgents.upcoming.state.done", { name: agent.name }) };
    }
    return { tone: "wait", sentence: t("reviewsAgents.upcoming.state.idle", { name: agent.name }) };
}

function UpcomingRow({
    dir,
    item,
    repoUrl,
    base,
    marked,
    mark,
}: {
    dir: string;
    item: UpcomingItem;
    repoUrl: string;
    base: string;
    marked: boolean;
    mark?: React.ReactNode;
}) {
    const t = useT();
    const word = useWordPhrase();
    const resume = useResume(dir, base);
    const { branch, agent } = item;
    const url = ticketUrl(branch, repoUrl);
    const panel = agentPanel(agent);
    const state = upcomingState(t, branch, agent);
    const afterText = afterPrText(t, branch);
    const answers = agent?.kind === "panel" && agent.state === "waiting" && !!panel;
    const stopped = stoppedWithoutPr(agent);
    const openTicket = () => {
        if (url) {
            fireAndForget(() => openWebLink(url));
        }
    };
    const goThere = () => fireAndForget(() => showPanel(panel));
    const runResume = () => resume.run(branch);
    const open = panel ? goThere : openTicket;
    const primary = answers
        ? { label: t("reviews.card.action.answer", { name: agent.name }), run: goThere, molten: true }
        : stopped
          ? { label: t("reviewsAgents.upcoming.resume.action"), run: runResume, molten: true }
          : panel
            ? { label: t("reviewsAgents.upcoming.goThere"), run: goThere, molten: false }
            : url
              ? { label: t("reviewsAgents.upcoming.openTicket"), run: openTicket, molten: false }
              : null;
    const openMenu = (e: React.MouseEvent) => {
        const items: ContextMenuItem[] = [];
        if (stopped) {
            items.push({ label: t("reviewsAgents.upcoming.resume.action"), click: runResume });
            if (panel) {
                items.push({ label: t("reviewsAgents.upcoming.goThere"), click: goThere });
            }
        }
        items.push({
            label: t("reviews.card.action.launch"),
            click: () => LaunchModel.getInstance().ask(dir, launchTargetOfBranch(branch)),
        });
        if (url && primary?.run !== openTicket) {
            items.push({ label: t("reviewsAgents.upcoming.openTicket"), click: openTicket });
        }
        showMenu(e, items);
    };
    return (
        <div
            role="listitem"
            tabIndex={0}
            data-branch={branch.branch}
            data-tone={state.tone}
            onClick={open}
            onKeyDown={(e) => {
                if (e.key !== "Enter" || e.target !== e.currentTarget) {
                    return;
                }
                e.preventDefault();
                open();
            }}
            aria-current={marked || undefined}
            className={cn(
                "relative flex cursor-pointer flex-col gap-1 border-b border-border py-2.5 pr-3 pl-[15px] outline-none last:border-b-0 hover:bg-hover focus-visible:bg-hover",
                marked && "bg-hover/60 ring-2 ring-accent/70 ring-inset"
            )}
            data-tip={panel ? t("reviewsAgents.upcoming.openAgent") : t("reviewsAgents.upcoming.openTicket")}
            data-testid="reviews-upcoming-row"
        >
            <span
                className="absolute inset-y-0 left-0 w-[3px]"
                style={{ background: RailColours[state.tone] }}
                aria-hidden
            />
            <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex min-w-0 items-center gap-1.5 text-13 leading-5 font-medium">
                        <NumberLink
                            kind="ticket"
                            number={branch.ticket}
                            url={url}
                            className="shrink-0 font-normal text-muted"
                            testId="reviews-upcoming-number"
                        >
                            #{branch.ticket}
                        </NumberLink>
                        {mark}
                        <span className="min-w-0 truncate" data-tip={branch.branch}>
                            {branch.title || branch.branch}
                        </span>
                    </div>
                    <StateLine state={state} />
                    {resume.note != null ? (
                        <div className="text-11 leading-4 text-secondary" data-testid="reviews-upcoming-resume-note">
                            {word(resume.note)}
                        </div>
                    ) : null}
                    <div className="flex min-h-4 flex-wrap items-center gap-x-3 gap-y-1 text-11 leading-4 text-muted">
                        {state.saysAhead ? null : <span>{aheadText(t, branch.ahead)}</span>}
                        {afterText ? <span data-testid="reviews-upcoming-after">{afterText}</span> : null}
                        {branch.remote && !state.saysStatus ? <span>{t("reviewsAgents.upcoming.remote")}</span> : null}
                        {branch.status && !state.saysStatus ? (
                            <span
                                data-tip={t("reviewsAgents.upcoming.statusTitle")}
                                data-testid="reviews-upcoming-status"
                            >
                                {boardStatusText(t, branch.status)}
                            </span>
                        ) : null}
                        <LaunchCardActions dir={dir} target={launchTargetOfBranch(branch)} runningOnly />
                    </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                    {primary != null ? (
                        <MoltenButton
                            variant={primary.molten ? "primary" : "secondary"}
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation();
                                primary.run();
                            }}
                            onKeyDown={stop}
                            disabled={primary.run === runResume && resume.busy}
                            data-tip={
                                primary.run === runResume
                                    ? t("reviewsAgents.upcoming.resume.title", {
                                          name: agent?.parentName || t("reviewsAgents.subagent.name"),
                                      })
                                    : undefined
                            }
                            className={cn(
                                "flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0",
                                !primary.molten && "whitespace-nowrap"
                            )}
                            data-testid="reviews-upcoming-primary"
                            data-molten={primary.molten || undefined}
                        >
                            {primary.label}
                        </MoltenButton>
                    ) : null}
                    <MoltenButton
                        variant="icon"
                        type="button"
                        onClick={openMenu}
                        onKeyDown={stop}
                        aria-haspopup="menu"
                        aria-label={t("reviewsAgents.upcoming.moreTitle", { ticket: branch.ticket })}
                        data-tip={t("reviews.card.more")}
                        className="h-[26px] w-[26px]"
                        data-testid="reviews-upcoming-more"
                    >
                        <i className="fa fa-solid fa-ellipsis text-12" aria-hidden />
                    </MoltenButton>
                </div>
            </div>
            {agent != null ? <AgentBar facts={agent} /> : null}
        </div>
    );
}

function StateLine({ state }: { state: UpcomingState }) {
    return (
        <div
            className={cn(
                "flex min-w-0 items-baseline gap-1.5 text-12 leading-4 font-medium",
                SentenceClasses[state.tone]
            )}
            data-testid="reviews-upcoming-state"
        >
            <StateMark kind={ToneMarks[state.tone]} className="self-center" />
            <span className="min-w-0 truncate">
                {state.sentence}
                {state.why ? <span className="font-normal text-secondary"> · {state.why}</span> : null}
            </span>
        </div>
    );
}

// A session's card (FR-REV-022 AC11): the tickets its sub-agents and background agents work on, one line each with
// its own state, and one Go there for the session's panel.
function SessionCard({
    dir,
    entry,
    repoUrl,
    base,
    marked,
    mark,
}: {
    dir: string;
    entry: Extract<UpcomingEntry, { kind: "session" }>;
    repoUrl: string;
    base: string;
    marked: string;
    mark?: React.ReactNode;
}) {
    const t = useT();
    const tCount = useTCount();
    const word = useWordPhrase();
    const now = useMinuteNow();
    const resume = useResume(dir, base);
    const name = entry.parentName;
    const stoppedItems = entry.items.filter((item) => stoppedWithoutPr(item.agent));
    const allStopped = !entry.waiting && stoppedItems.length === entry.items.length;
    const tone: CardTone = entry.waiting ? "you" : allStopped ? "wait" : "agent";
    const sentence = entry.waiting
        ? t("reviews.card.state.agentWaiting", { name: name || t("reviews.card.anAgent") })
        : allStopped
          ? tCount("reviewsAgents.upcoming.session.stopped", entry.items.length)
          : tCount("reviewsAgents.upcoming.session.orchestrates", entry.items.length, {
                name: name || t("reviews.card.anAgent"),
            });
    const goThere = () => fireAndForget(() => showPanel(entry.parentBlockId));
    const openMenu = (e: React.MouseEvent) => {
        const items: ContextMenuItem[] = [
            ...stoppedItems.map((item) => ({
                label: t("reviewsAgents.upcoming.session.resume", { ticket: item.branch.ticket }),
                click: () => resume.run(item.branch),
            })),
            ...entry.items.map((item) => ({
                label: t("reviewsAgents.upcoming.session.launch", { ticket: item.branch.ticket }),
                click: () => LaunchModel.getInstance().ask(dir, launchTargetOfBranch(item.branch)),
            })),
        ];
        showMenu(e, items);
    };
    return (
        <div
            role="listitem"
            tabIndex={0}
            data-session={entry.parentBlockId}
            data-tone={tone}
            onClick={goThere}
            onKeyDown={(e) => {
                if (e.key !== "Enter" || e.target !== e.currentTarget) {
                    return;
                }
                e.preventDefault();
                goThere();
            }}
            className="relative flex cursor-pointer flex-col gap-1 border-b border-border py-2.5 pr-3 pl-[15px] outline-none last:border-b-0 hover:bg-hover focus-visible:bg-hover"
            data-tip={t("reviewsAgents.upcoming.openAgent")}
            data-testid="reviews-upcoming-session"
        >
            <span className="absolute inset-y-0 left-0 w-[3px]" style={{ background: RailColours[tone] }} aria-hidden />
            <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex min-w-0 items-center gap-1.5 text-13 leading-5 font-medium">
                        <span className="min-w-0 truncate text-secondary">
                            {name
                                ? t("reviewsAgents.upcoming.session.title", { name })
                                : t("reviewsAgents.upcoming.session.titleUnknown")}
                        </span>
                        {mark}
                        <span className="shrink-0 rounded-4 border border-border px-1 text-10 leading-[14px] font-semibold tracking-[0.06em] text-muted uppercase">
                            {tCount("reviewsAgents.upcoming.session.agents", entry.items.length)}
                        </span>
                    </div>
                    <StateLine state={{ tone, sentence }} />
                    {resume.note != null ? (
                        <div className="text-11 leading-4 text-secondary" data-testid="reviews-upcoming-resume-note">
                            {word(resume.note)}
                        </div>
                    ) : null}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                    <MoltenButton
                        variant={entry.waiting ? "primary" : "secondary"}
                        type="button"
                        onClick={(e) => {
                            e.stopPropagation();
                            goThere();
                        }}
                        onKeyDown={stop}
                        className={cn(
                            "flex h-[26px] shrink-0 items-center gap-1.5 px-2.5 py-0",
                            !entry.waiting && "whitespace-nowrap"
                        )}
                        data-testid="reviews-upcoming-primary"
                    >
                        {entry.waiting
                            ? t("reviews.card.action.answer", { name })
                            : t("reviewsAgents.upcoming.goThere")}
                    </MoltenButton>
                    <MoltenButton
                        variant="icon"
                        type="button"
                        onClick={openMenu}
                        onKeyDown={stop}
                        aria-haspopup="menu"
                        aria-label={t("reviews.card.more")}
                        data-tip={t("reviews.card.more")}
                        className="h-[26px] w-[26px]"
                        data-testid="reviews-upcoming-more"
                    >
                        <i className="fa fa-solid fa-ellipsis text-12" aria-hidden />
                    </MoltenButton>
                </div>
            </div>
            <div className="-mx-3 -mb-2.5 mt-1 flex flex-col border-t border-border bg-black/10">
                {entry.items.map((item) => (
                    <SessionLine
                        key={item.branch.branch}
                        item={item}
                        now={now}
                        url={ticketUrl(item.branch, repoUrl)}
                        marked={marked === item.branch.branch}
                    />
                ))}
            </div>
        </div>
    );
}

function SessionLine({ item, now, url, marked }: { item: UpcomingItem; now: number; url: string; marked: boolean }) {
    const t = useT();
    const { branch, agent } = item;
    const working = agent.kind === "background" || agent.state === "working";
    const stopped = stoppedWithoutPr(agent);
    const stateText =
        agent.kind === "background"
            ? t("reviewsAgents.state.background")
            : stopped
              ? t("reviewsAgents.upcoming.stoppedLine")
              : agent.subState === "done"
                ? t("reviewsAgents.subagent.finishedAgo", { duration: duration(now - (agent.since ?? now), "coarse") })
                : agent.subState === "quiet"
                  ? t("reviewsAgents.subagent.state.quiet")
                  : t("reviewsAgents.state.working");
    const detail =
        agent.kind === "background"
            ? t("reviewsAgents.upcoming.session.background")
            : stopped
              ? aheadText(t, branch.ahead)
              : agentFactsLine(agentFacts(agent)) || (branch.status ? boardStatusText(t, branch.status) : "");
    return (
        <div
            tabIndex={-1}
            data-branch={branch.branch}
            onClick={(e) => {
                if (!url) {
                    return;
                }
                e.stopPropagation();
                fireAndForget(() => openWebLink(url));
            }}
            className={cn(
                "flex min-w-0 items-center gap-2 border-b border-border/60 px-3 py-1.5 pl-[15px] text-11 leading-4 text-muted outline-none last:border-b-0",
                url && "cursor-pointer hover:text-secondary",
                marked && "ring-2 ring-accent/70 ring-inset"
            )}
            data-tip={url ? t("reviewsAgents.upcoming.openTicket") : undefined}
            data-testid="reviews-upcoming-session-line"
        >
            <NumberLink
                kind="ticket"
                number={branch.ticket}
                url={url}
                className="shrink-0 font-semibold text-muted"
                testId="reviews-upcoming-session-number"
            >
                #{branch.ticket}
            </NumberLink>
            <span className="min-w-0 truncate text-secondary">{branch.title || branch.branch}</span>
            {working && agent.kind !== "background" ? (
                <DominoLoader className="shrink-0 text-[var(--mt-state-working)]" label={stateText} />
            ) : (
                <span className="shrink-0">· {stateText}</span>
            )}
            <span className="ml-auto shrink-0">{detail}</span>
        </div>
    );
}
