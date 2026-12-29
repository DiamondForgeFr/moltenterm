// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A launch in line, drawn next to the real agents (FR-MC-056, #2995). It is not an agent: no portrait but an empty seat
// (dashed, with its number), no live state but its place in the line, a muted ground, and what it waits for under its
// title. WaitingLine is the Project view's flat line (the Now card), WaitingCard the Brokk panel's row; both are
// components of their own, so the panel's rework (a ticket of its own) takes the card without touching the agents' rows.
// When the launch starts, the surface draws the agent in its place (ArrivalSeat carries the seat's outline into the
// portrait); the engine and the budget are not here.

import { cn, fireAndForget } from "@/util/util";
import { t, useT } from "../i18n/i18n";
import { MoltentermNotifications } from "../notifications-store";
import { NumberLink } from "../reviews/reviews-number-link";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { Tag } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import {
    failureText,
    launchAgentName,
    needsHand,
    placeOf,
    placeTotal,
    priorityLabel,
    projectName,
    QueueLaunch,
    terminalLate,
    whyText,
} from "./agent-queue-model";
import "./agent-queue.css";
import {
    FailureActions,
    MoveButtons,
    RemoveAsk,
    RemoveIcon,
    StartConfirm,
    StartNowButton,
    useLaunchControls,
} from "./launch-controls";

export type SeatKind = "waiting" | "starting" | "held" | "half";

// The place a person will take, empty: dashed, the number of the launch in its line inside. Dominoes while the launcher
// works on it, "!" when it waits for the developer, filled (half) while it turns into its agent.
export function Seat({ kind, number }: { kind: SeatKind; number?: number }) {
    return (
        <span className="mt-q-seat" data-seat={kind} data-testid="launch-seat" aria-hidden>
            {kind === "starting" ? <DominoLoader className="mt-q-seat-dom" /> : null}
            {kind === "held" ? "!" : null}
            {kind === "waiting" ? number : null}
        </span>
    );
}

// The outline of the seat fills while the portrait of the agent comes in over it: drawn once, on an agent that was a
// launch in line a moment ago. Under reduced motion the durations are zero and it is gone at once.
export function ArrivalSeat() {
    return <span className="mt-q-arrival" data-testid="launch-arrival" aria-hidden />;
}

function seatOf(launch: QueueLaunch): SeatKind {
    if (launch.state === "starting" || launch.state === "started") {
        return "starting";
    }
    return needsHand(launch) ? "held" : "waiting";
}

// The launch's own words for its place, long for the head of the line: "1 of 5 in line", "2 of 5".
function placeText(
    t: ReturnType<typeof useT>,
    launch: QueueLaunch,
    line: readonly QueueLaunch[],
    scope: "project" | "computer"
) {
    const position = placeOf(launch, scope);
    const count = placeTotal(line, scope);
    return t(position === 1 ? "agentQueue.place" : "agentQueue.placeShort", { position, count });
}

function placeTitle(t: ReturnType<typeof useT>, launch: QueueLaunch, all: readonly QueueLaunch[]) {
    return t("agentQueue.placeTitle", {
        project: placeOf(launch, "project"),
        computer: placeOf(launch, "computer"),
        count: placeTotal(all, "computer"),
    });
}

// What the launch's row says under its title: why it waits, the sentence of a failed start, or what the launcher does.
export function launchDetail(launch: QueueLaunch, now: number): string {
    if (launch.state === "started") {
        return t(terminalLate(launch, now) ? "agentQueue.startedLate" : "agentQueue.startingDetail");
    }
    if (needsHand(launch)) {
        return failureText(launch);
    }
    return whyText(launch, now);
}

// A launch that started whose terminal has not shown as an agent after the grace: the way to its pane.
function GoToStarted({ launch, variant }: { launch: QueueLaunch; variant: "link" | "ghost" }) {
    const t = useT();
    return (
        <MoltenButton
            type="button"
            variant={variant}
            tone="accent"
            size="sm"
            onClick={() =>
                fireAndForget(() =>
                    MoltentermNotifications.getInstance().goTo({
                        workspaceid: launch.workspaceid,
                        tabid: launch.tabid,
                        blockid: launch.blockid,
                    })
                )
            }
            data-testid="launch-go"
        >
            {t("boss.card.goTo")}
        </MoltenButton>
    );
}

function TicketTitle({ launch }: { launch: QueueLaunch }) {
    const title = (launch.title ?? "").trim();
    return (
        <NumberLink
            kind="ticket"
            number={launch.ticket}
            url={launch.ticketurl ?? ""}
            className="mt-q-link"
            title={title ? `#${launch.ticket} ${title}` : undefined}
            testId="launch-ticket"
        >
            <span className="mt-q-tn">#{launch.ticket}</span>
            {title ? ` ${title}` : ""}
        </NumberLink>
    );
}

export function PriorityTag({ launch }: { launch: QueueLaunch }) {
    const label = priorityLabel(launch);
    if (label === "") {
        return null;
    }
    return (
        <Tag tone={launch.priority === "high" ? "warning" : "neutral"} data-testid="launch-priority">
            {label}
        </Tag>
    );
}

// The Project view's line (the Now card): the seat, "#418 Export the usage as CSV", its place on the right, and under it
// why it waits. On hover and on keyboard focus the place gives way to the buttons.
export function WaitingLine({
    launch,
    line,
    all,
    now,
}: {
    launch: QueueLaunch;
    // The launches of this project in line, for "2 of 5"; all: every launch of the queue, for the moves.
    line: readonly QueueLaunch[];
    all: readonly QueueLaunch[];
    now: number;
}) {
    const t = useT();
    const controls = useLaunchControls(launch);
    const hand = needsHand(launch);
    const waiting = launch.state === "waiting" && !hand;
    const starting = launch.state === "starting" || launch.state === "started";
    const late = launch.state === "started" && terminalLate(launch, now);
    const detail = launchDetail(launch, now);
    const pinned = controls.asking || controls.confirming != null;
    return (
        <div
            className="mt-q-line"
            data-state={launch.state}
            data-hand={hand ? "" : undefined}
            data-acts={waiting ? "" : undefined}
            data-pinned={pinned ? "" : undefined}
            data-testid="project-launch"
            data-launch={launch.id}
            data-motion-key={launch.id}
        >
            <div className="mt-q-l1">
                <Seat kind={seatOf(launch)} number={placeOf(launch, "project")} />
                <span className="mt-q-who">
                    <TicketTitle launch={launch} />
                </span>
                {waiting ? <PriorityTag launch={launch} /> : null}
                <span className="mt-q-end">
                    {hand ? (
                        <span className="mt-q-place" data-tone="blocked">
                            {t("agentQueue.failed.title")}
                        </span>
                    ) : starting ? (
                        <span className="mt-q-place">{t(late ? "agentQueue.started" : "agentQueue.starting")}</span>
                    ) : (
                        <span className="mt-q-place" data-tip={placeTitle(t, launch, all)} data-testid="launch-place">
                            {placeText(t, launch, line, "project")}
                        </span>
                    )}
                    {waiting ? (
                        <span className="mt-q-acts">
                            <MoveButtons launch={launch} all={all} controls={controls} />
                            <StartNowButton launch={launch} controls={controls} variant="link" />
                        </span>
                    ) : null}
                </span>
            </div>
            {detail ? (
                <div className="mt-q-l2" data-testid="launch-detail">
                    {detail}
                </div>
            ) : null}
            {controls.problem ? (
                <div className="mt-q-l2" data-tone="blocked" role="status" data-testid="launch-problem">
                    {controls.problem}
                </div>
            ) : null}
            <RemoveAsk controls={controls} />
            {hand && !controls.asking ? (
                <div className="mt-q-l3">
                    <FailureActions launch={launch} controls={controls} variant="link" remove />
                </div>
            ) : null}
            {late ? (
                <div className="mt-q-l3">
                    <GoToStarted launch={launch} variant="link" />
                </div>
            ) : null}
            <StartConfirm launch={launch} controls={controls} />
        </div>
    );
}

// Brokk's row: the seat in a column on the left like the agents' portraits, then "In line · 3 of 5" where an agent says
// its state, the title, the project and why, and the actions on a line of their own, always shown.
export function WaitingCard({
    launch,
    line,
    all,
    now,
}: {
    launch: QueueLaunch;
    line: readonly QueueLaunch[];
    all: readonly QueueLaunch[];
    now: number;
}) {
    const t = useT();
    const controls = useLaunchControls(launch);
    const hand = needsHand(launch);
    const waiting = launch.state === "waiting" && !hand;
    const starting = launch.state === "starting" || launch.state === "started";
    const late = launch.state === "started" && terminalLate(launch, now);
    const detail = launchDetail(launch, now);
    const position = placeOf(launch, "computer");
    const count = placeTotal(line, "computer");
    return (
        <li
            className={cn("mt-brokk-row mt-brokk-row-p mt-q-card", hand && "is-held")}
            data-testid="brokk-launch-row"
            data-launch={launch.id}
            data-motion-key={launch.id}
            data-state={launch.state}
            data-hand={hand ? "" : undefined}
        >
            <Seat kind={seatOf(launch)} number={position} />
            <div className="mt-q-card-main">
                <div className="mt-brokk-rh">
                    {hand ? <StateMark kind="blocked" /> : null}
                    <span className="mt-q-state" data-tone={hand ? "blocked" : undefined} data-testid="launch-state">
                        {hand
                            ? t("agentQueue.failed.title")
                            : starting
                              ? t(late ? "agentQueue.started" : "agentQueue.starting")
                              : t("agentQueue.inLine", { position, count })}
                    </span>
                    {waiting ? <PriorityTag launch={launch} /> : null}
                    <span className="mt-brokk-when">{launchAgentName(launch)}</span>
                </div>
                <div className="mt-brokk-rt mt-q-title">
                    <TicketTitle launch={launch} />
                </div>
                <div className="mt-brokk-rs flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    {hand ? null : <span data-testid="launch-project">{projectName(launch.dir)}</span>}
                    {detail ? (
                        <span data-testid="launch-detail" data-tone={hand ? "blocked" : undefined}>
                            {detail}
                        </span>
                    ) : null}
                </div>
                {controls.problem ? (
                    <div className="mt-brokk-rs" data-tone="blocked" role="status" data-testid="launch-problem">
                        {controls.problem}
                    </div>
                ) : null}
                <RemoveAsk controls={controls} />
                {controls.asking ? null : (
                    <div className="mt-brokk-ra">
                        {late ? <GoToStarted launch={launch} variant="ghost" /> : null}
                        {waiting ? <StartNowButton launch={launch} controls={controls} variant="ghost" /> : null}
                        {hand ? (
                            <FailureActions launch={launch} controls={controls} variant="ghost" remove={false} />
                        ) : null}
                        {waiting || hand ? (
                            <span className="mt-brokk-ra-end">
                                {waiting ? (
                                    <MoveButtons launch={launch} all={all} controls={controls} />
                                ) : (
                                    <RemoveIcon controls={controls} />
                                )}
                            </span>
                        ) : null}
                    </div>
                )}
                <StartConfirm launch={launch} controls={controls} />
            </div>
        </li>
    );
}
