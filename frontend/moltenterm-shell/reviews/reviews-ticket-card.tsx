// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The card of a ticket delivered in several parts (FR-REV-037, DS-REV-020): the ticket's rail, number and title, one
// line that counts its parts, and under it the parts as flat rows, indented behind a thin line and divided by hairlines,
// never boxes in a box. In progress draws each part read only (PartSummaryRow); Ready to merge and Needs you hold the
// parts that are theirs as the panel's own rows (ReviewRow with its part), each with its own action. The words Ticket,
// Task and PR stand before every number, and the numbers are links.

import { cn } from "@/util/util";
import { Check } from "lucide-react";
import { useT, useTCount } from "../i18n/i18n";
import { useWordPhrase } from "../i18n/phrase";
import { StateMark, type StateMarkKind } from "../state-mark";
import { summaryLine } from "../summary-line";
import { SentenceClasses } from "./reviews-card";
import type { CardTone, CardTurn } from "./reviews-card-model";
import { NumberLink } from "./reviews-number-link";
import { OwnerChip } from "./reviews-owners";
import type { OwnerFacts } from "./reviews-owners-model";
import { RowRail } from "./reviews-rail";
import { countedIn, partTally, type PartState, type TicketEntry, type TicketPart } from "./reviews-ticket-model";

// The ticket's own card is the heat of the section it stands in: what can be merged, what needs the developer, what runs.
const TurnTones: Record<CardTurn, CardTone> = { ready: "ready", yours: "you", waiting: "running", agents: "wait" };

const TurnMarks: Record<CardTurn, StateMarkKind> = {
    ready: "ready",
    yours: "waiting",
    waiting: "running",
    agents: "draft",
};

const PartMarks: Record<Exclude<PartState, "merged">, StateMarkKind> = {
    ready: "ready",
    running: "running",
    missing: "waiting",
    todo: "draft",
};

// The words of the ticket's line, by the section it stands in: In progress counts what is merged and what is ready of the
// whole ticket, Ready to merge and Needs you count the parts they hold.
function useTicketLine(entry: TicketEntry, turn: CardTurn): string {
    const t = useT();
    const tCount = useTCount();
    const tally = partTally(entry.group);
    if (turn === "ready" || turn === "yours") {
        const here = countedIn(entry.group, entry.parts);
        if (here === 0) {
            return t("reviews.ticket.parts", { number: entry.group.ticket });
        }
        return tCount(turn === "ready" ? "reviews.ticket.readyOf" : "reviews.ticket.needsOf", here, {
            total: tally.total,
        });
    }
    return (
        summaryLine([
            tCount("reviews.ticket.merged", tally.merged, { total: tally.total }),
            tally.ready > 0 && tCount("reviews.ticket.readyCount", tally.ready),
            tally.total > tally.shown && tCount("reviews.ticket.moreParts", tally.total - tally.shown),
        ]) ?? t("reviews.ticket.parts", { number: entry.group.ticket })
    );
}

export function TicketCard({
    entry,
    turn,
    owner,
    ownerByHand,
    children,
}: {
    entry: TicketEntry;
    turn: CardTurn;
    owner?: OwnerFacts;
    ownerByHand?: boolean;
    children: React.ReactNode;
}) {
    const t = useT();
    const { group } = entry;
    const line = useTicketLine(entry, turn);
    const tone = TurnTones[turn];
    return (
        <div
            role="listitem"
            className="relative flex flex-col gap-1 px-4 py-2.5"
            aria-label={`${t("reviews.words.ticket", { number: group.ticket })}: ${group.title}, ${line}`}
            data-testid="reviews-ticket"
            data-ticket={group.ticket}
            data-turn={turn}
            data-parts={group.by}
        >
            <RowRail tone={tone} />
            <div className="flex min-w-0 items-center gap-1.5 text-13 leading-5 font-medium">
                <NumberLink
                    kind="ticket"
                    number={group.ticket}
                    url={group.url}
                    className="shrink-0 font-normal text-muted"
                    testId="reviews-ticket-number"
                >
                    {t("reviews.words.ticket", { number: group.ticket })}
                </NumberLink>
                <span className="min-w-0 truncate" data-tip={group.title}>
                    {group.title}
                </span>
                <span className="ml-auto" />
                <OwnerChip owner={owner} byHand={ownerByHand} />
            </div>
            <div
                className={cn(
                    "flex min-w-0 items-baseline gap-1.5 text-12 leading-4 font-medium",
                    SentenceClasses[tone]
                )}
                data-testid="reviews-ticket-state"
            >
                <StateMark kind={TurnMarks[turn]} className="self-center" />
                <span className="min-w-0 truncate" data-tip={line}>
                    {line}
                </span>
            </div>
            <div
                role="list"
                aria-label={t("reviews.ticket.parts", { number: group.ticket })}
                className="mt-1.5 ml-1 flex flex-col border-l border-border pl-3.5 [&>*+*]:border-t [&>*+*]:border-border"
                data-testid="reviews-ticket-parts"
            >
                {children}
            </div>
        </div>
    );
}

// A part in In progress: read only, with no action, as the ticket's whole story. A part whose pull request is listed in
// In progress (home) is the row of that pull request, focusable and opening its review; the others are the same part as
// the section that holds it lists it, and carry no number of the list, so a pull request is one row of the keyboard.
export function PartSummaryRow({
    part,
    home,
    selected,
    marked,
    onSelect,
    onOpen,
}: {
    part: TicketPart;
    home: boolean;
    selected: boolean;
    marked: boolean;
    onSelect: () => void;
    onOpen: () => void;
}) {
    const t = useT();
    const word = useWordPhrase();
    const text = word(part.text);
    const quiet = part.state === "merged" || part.state === "todo";
    const numberWord = t(part.kind === "task" ? "reviews.words.task" : "reviews.words.pr", { number: part.number });
    const prWord =
        part.prNumber != null
            ? t(part.draft ? "reviews.part.prDraft" : "reviews.card.prChip", { number: part.prNumber })
            : "";
    return (
        <div
            role="listitem"
            tabIndex={home ? 0 : undefined}
            data-pr={home ? part.pr?.number : undefined}
            data-testid="reviews-part"
            data-part-state={part.state}
            data-part={part.key}
            aria-label={[numberWord, part.title, text, prWord].filter(Boolean).join(", ")}
            aria-current={selected || undefined}
            onClick={
                home
                    ? () => {
                          onSelect();
                          onOpen();
                      }
                    : undefined
            }
            onFocus={home ? onSelect : undefined}
            className={cn(
                "flex items-center gap-2.5 py-[7px] outline-none",
                home && "cursor-pointer hover:bg-hover focus-visible:bg-hover",
                selected && "bg-hover/60",
                marked && "ring-2 ring-accent/70 ring-inset"
            )}
        >
            {part.state === "merged" ? (
                <Check
                    size={12}
                    strokeWidth={2.5}
                    className="shrink-0 text-[var(--mt-state-ready)]"
                    aria-hidden
                    data-testid="reviews-part-merged-mark"
                />
            ) : (
                <StateMark kind={PartMarks[part.state]} className="shrink-0" testId="reviews-part-mark" />
            )}
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex min-w-0 items-baseline gap-1.5 text-12 leading-[17px]">
                    <NumberLink
                        kind={part.kind === "task" ? "ticket" : "pr"}
                        number={part.number}
                        url={part.url}
                        className="shrink-0 font-normal text-muted"
                        testId="reviews-part-number"
                    >
                        {numberWord}
                    </NumberLink>
                    <span className={cn("min-w-0 truncate", quiet && "text-muted")} data-tip={part.title}>
                        {part.title}
                    </span>
                </div>
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-11 leading-4">
                    <span
                        className={cn(
                            "min-w-0",
                            part.state === "ready" ? "font-medium text-[var(--mt-state-ready)]" : "text-secondary"
                        )}
                        data-testid="reviews-part-state"
                    >
                        {text}
                    </span>
                    {part.prNumber != null ? (
                        <NumberLink
                            kind="pr"
                            number={part.prNumber}
                            url={part.prUrl ?? ""}
                            className="shrink-0 whitespace-nowrap text-muted tabular-nums"
                            testId="reviews-part-pr"
                        >
                            {prWord}
                        </NumberLink>
                    ) : null}
                    {part.ci != null ? (
                        <span
                            className="inline-flex items-center gap-1 whitespace-nowrap text-muted"
                            data-testid="reviews-part-ci"
                        >
                            {part.ci.tone === "ok" ? (
                                <i className="text-success not-italic" aria-hidden>
                                    ✓
                                </i>
                            ) : null}
                            {word(part.ci.text)}
                        </span>
                    ) : null}
                </div>
            </div>
        </div>
    );
}
